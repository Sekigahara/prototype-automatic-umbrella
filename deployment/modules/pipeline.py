"""Acquisition pipeline: fetch the latest reading at a fixed rate and pass it to every sink."""
import logging
import time
from dataclasses import dataclass, field
from datetime import datetime
from typing import List, Optional, Sequence

from .config import AcquisitionConfig, RetryConfig
from .events import Tick
from .reading import ReadingError
from .sinks import ReadingSink
from .sources import SourceUnavailable, WeatherSource
from .timeline import ReadingStatus, Timeline

log = logging.getLogger("jetson_client")


class FixedRateTicker:
    """Wakes up every ``interval`` seconds on a fixed grid, so the rate does not drift with fetch time."""

    def __init__(self, interval_s: float, clock=time.monotonic, sleep=time.sleep) -> None:
        self._interval = interval_s
        self._clock, self._sleep = clock, sleep
        self._next: Optional[float] = None

    def reset(self) -> None:
        self._next = None

    def wait(self) -> None:
        now = self._clock()
        if self._next is None:
            self._next = now
            return
        self._next += self._interval
        if self._next < now:                       # fell behind (slow fetch): restart the grid from now
            log.debug("fetch overran the %.2f s interval by %.2f s", self._interval, now - self._next)
            self._next = now
        self._sleep(max(0.0, self._next - now))


class Backoff:
    """Growing delays between reconnection attempts."""

    def __init__(self, config: RetryConfig) -> None:
        self._config = config
        self._delay = config.initial_delay_s

    def reset(self) -> None:
        self._delay = self._config.initial_delay_s

    def next_delay(self) -> float:
        delay = self._delay
        self._delay = min(self._config.max_delay_s, self._delay * self._config.backoff_factor)
        return delay


@dataclass
class PipelineStats:
    started_at: float = field(default_factory=time.monotonic)
    ticks: int = 0
    readings: int = 0
    new_minutes: int = 0
    skipped_steps: int = 0
    repeats: int = 0
    empty: int = 0
    errors: int = 0
    outages: int = 0
    downtime_s: float = 0.0

    clock_changes: int = 0

    def count(self, status: ReadingStatus, skipped: int) -> None:
        self.readings += 1
        if status is ReadingStatus.REPEAT:
            self.repeats += 1
        else:
            self.new_minutes += 1
        if status in (ReadingStatus.JUMP, ReadingStatus.BACKWARD):
            self.clock_changes += 1
        self.skipped_steps += skipped

    def summary(self) -> str:
        run = time.monotonic() - self.started_at
        return (f"ran {run:.1f} s | fetches {self.ticks} | readings {self.readings} "
                f"(new minutes {self.new_minutes}, repeats {self.repeats}, missed minutes {self.skipped_steps}, "
                f"clock changes {self.clock_changes}) | "
                f"no data {self.empty} | errors {self.errors} | outages {self.outages} ({self.downtime_s:.1f} s down)")


class AcquisitionPipeline:
    """source --(every interval)--> timeline check --> sinks"""

    def __init__(self, source: WeatherSource, sinks: Sequence[ReadingSink], acquisition: AcquisitionConfig,
                 retry: RetryConfig, timeline: Optional[Timeline] = None) -> None:
        self._source = source
        self._sinks: List[ReadingSink] = list(sinks)
        self._config = acquisition
        self._timeline = timeline or Timeline(acquisition.expected_step_s, acquisition.stale_after_s,
                                              acquisition.jump_after_s)
        self._ticker = FixedRateTicker(acquisition.interval_s)
        self._backoff = Backoff(retry)
        self.stats = PipelineStats()
        self._waiting_logged = False
        self._stale_checked = False

    def run(self) -> PipelineStats:
        log.info("source: %s", self._source.name)
        log.info("fetching every %.2f s%s", self._config.interval_s,
                 f", {self._config.max_ticks} times" if self._config.max_ticks else " until Ctrl+C")
        try:
            self._wait_until_reachable(first=True)
            while self._config.max_ticks is None or self.stats.ticks < self._config.max_ticks:
                self._ticker.wait()
                self._tick()
        except KeyboardInterrupt:
            log.info("stopped by Ctrl+C")
        finally:
            self._close()
        return self.stats

    # ---------- one fetch ----------
    def _tick(self) -> None:
        self.stats.ticks += 1
        try:
            reading = self._source.fetch()
        except SourceUnavailable as e:
            log.warning("lost the source: %s", e)
            self._wait_until_reachable(first=False)
            return
        except ReadingError as e:
            self.stats.errors += 1
            log.error("fetch #%d: bad reading skipped: %s", self.stats.ticks, e)
            return

        if reading is None:
            self.stats.empty += 1
            if not self._waiting_logged:
                log.warning("no reading yet: open the simulator page in a browser so it starts sending weather")
                self._waiting_logged = True
            return
        if self._waiting_logged:
            log.info("first reading received")
            self._waiting_logged = False

        update = self._timeline.update(reading, time.monotonic())
        self.stats.count(update.status, update.skipped_steps)
        tick = Tick(self.stats.ticks, datetime.now().astimezone(), reading, update)
        for sink in self._sinks:
            sink.handle(tick)
        self._check_stale_source(update.is_stale)

    def _check_stale_source(self, is_stale: bool) -> None:
        """When the data stops moving, ask the source why (e.g. no simulator page connected)."""
        if is_stale and not self._stale_checked:
            self._stale_checked = True
            try:
                log.info("source status: %s", self._source.check())
            except SourceUnavailable as e:
                log.warning("source status unavailable: %s", e)
        elif not is_stale:
            self._stale_checked = False

    # ---------- connection ----------
    def _wait_until_reachable(self, first: bool) -> None:
        down_since = time.monotonic()
        attempt = 0
        if not first:
            self.stats.outages += 1
        while True:
            attempt += 1
            try:
                status = self._source.check()
                break
            except SourceUnavailable as e:
                delay = self._backoff.next_delay()
                log.warning("source unreachable (attempt %d): %s - retrying in %.1f s", attempt, e, delay)
                time.sleep(delay)
        self._backoff.reset()
        self._ticker.reset()
        if first:
            log.info("connected: %s", status)
        else:
            down = time.monotonic() - down_since
            self.stats.downtime_s += down
            log.info("reconnected after %.1f s: %s", down, status)

    def _close(self) -> None:
        for sink in self._sinks:
            try:
                sink.close()
            except Exception:                       # one failing sink must not hide the others
                log.exception("closing %s failed", type(sink).__name__)
        self._source.close()
        log.info("summary: %s", self.stats.summary())
