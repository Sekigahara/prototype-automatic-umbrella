"""What happens to each fetched reading. The pipeline hands every Tick to all of its sinks;
later stages (preprocessing, inference, motor command) can be added as further sinks."""
import csv
import logging
from abc import ABC, abstractmethod
from pathlib import Path
from typing import IO, Optional

from .config import RecordConfig
from .events import Tick
from .logging_setup import Painter
from .timeline import ReadingStatus, TimelineUpdate

log = logging.getLogger("jetson_client")


class ReadingSink(ABC):
    @abstractmethod
    def handle(self, tick: Tick) -> None:
        """Process one fetched reading."""

    def close(self) -> None:
        """Flush and release resources."""


class ConsoleReporter(ReadingSink):
    """Prints one line per fetch (or per new simulated minute) and explains unusual timing once."""

    STATUS_WIDTH = 20
    STATUS_COLORS = {
        ReadingStatus.FIRST: "cyan", ReadingStatus.NEW: "green", ReadingStatus.SKIPPED: "yellow",
        ReadingStatus.JUMP: "magenta", ReadingStatus.REPEAT: "grey", ReadingStatus.BACKWARD: "magenta",
    }

    def __init__(self, painter: Painter, show_every_tick: bool) -> None:
        self._paint = painter
        self._show_every_tick = show_every_tick
        self._stale_warned = False
        self._skipping = False

    def handle(self, tick: Tick) -> None:
        u = tick.update
        if u.status is not ReadingStatus.REPEAT or self._show_every_tick:
            log.info(self._line(tick))
        self._explain(u)

    def _explain(self, u: TimelineUpdate) -> None:
        """Warn once when something unusual starts, and note when it ends."""
        if u.status is ReadingStatus.SKIPPED and not self._skipping:
            log.warning("the simulator moves %s per fetch, so %d minute(s) in between are not fetched "
                        "(shown as 'missed' on each line until it slows down)", _span(u.step_s), u.skipped_steps)
            self._skipping = True
        elif u.status is ReadingStatus.NEW and self._skipping:
            log.info("one simulated minute per fetch again, nothing missed")
            self._skipping = False
        if u.status is ReadingStatus.JUMP:
            log.info("simulated clock jumped forward %s (month or hour changed in the simulator)", _span(u.step_s))
        elif u.status is ReadingStatus.BACKWARD:
            log.warning("simulated clock went back %s (simulator reset or month or hour changed)", _span(-u.step_s))
        if u.is_stale and not self._stale_warned:
            log.warning("simulated time has not moved for %.0f s (simulator paused, its clock stopped, "
                        "or the page is in the background)", u.stale_for_s)
            self._stale_warned = True
        elif u.status is not ReadingStatus.REPEAT and self._stale_warned:
            log.info("simulated time is moving again")
            self._stale_warned = False

    def _line(self, tick: Tick) -> str:
        r, u, p = tick.reading, tick.update, self._paint
        status = p(f"{self._status_text(u):<{self.STATUS_WIDTH}}", self.STATUS_COLORS[u.status])
        rain = p("RAIN", "blue") if r.is_raining else "dry "
        lux = f"{r.illuminance:>7,.0f} lx" if r.illuminance is not None else "      - lx"
        context = f"{r.situation or 'normal':<9} canopy {r.canopy or '-'}"
        return (f"#{tick.number:05d} sim {r.timestamp:%Y-%m-%d %H:%M} {status} | "
                f"{r.temperature:5.1f}°C {r.humidity:5.1f}% {r.wind_speed:4.1f} m/s {rain} {lux} | {context}")

    @staticmethod
    def _status_text(u: TimelineUpdate) -> str:
        if u.status is ReadingStatus.FIRST:
            return "first"
        if u.status is ReadingStatus.REPEAT:
            return "same minute"
        if u.status is ReadingStatus.BACKWARD:
            return f"back {_span(-u.step_s)}"
        if u.status is ReadingStatus.JUMP:
            return f"jump +{_span(u.step_s)}"
        if u.status is ReadingStatus.SKIPPED:
            return f"+{_span(u.step_s)}, {u.skipped_steps} missed"
        return f"+{_span(u.step_s)}"


def _span(seconds: float) -> str:
    """Readable length of simulated time: 45 s, 15 min, 2.5 h, 122 d."""
    s = abs(seconds)
    if s < 60:
        return f"{s:.0f} s"
    if s < 3600:
        return f"{s / 60:.0f} min"
    if s < 86400:
        return f"{s / 3600:.1f} h"
    return f"{s / 86400:.0f} d"


class CsvRecorder(ReadingSink):
    """Appends every fetched reading to a CSV file (flushed after each row)."""

    COLUMNS = ["tick", "fetched_at", "status", "step_s", "skipped_steps", "timestamp", "temperature", "humidity",
               "wind_speed", "rain_flag", "illuminance", "situation", "canopy", "canopy_reason"]

    def __init__(self, config: RecordConfig) -> None:
        self.path: Path = config.path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        write_header = not (config.append and self.path.exists() and self.path.stat().st_size > 0)
        self._file: Optional[IO[str]] = open(self.path, "a" if config.append else "w", newline="", encoding="utf-8")
        self._writer = csv.DictWriter(self._file, fieldnames=self.COLUMNS)
        if write_header:
            self._writer.writeheader()
        self.rows = 0
        log.info("recording readings to %s", self.path)

    def handle(self, tick: Tick) -> None:
        row = tick.reading.to_row()
        row.update(tick=tick.number, fetched_at=tick.fetched_at.isoformat(timespec="milliseconds"),
                   status=tick.update.status.value, step_s=tick.update.step_s,
                   skipped_steps=tick.update.skipped_steps)
        self._writer.writerow(row)
        self._file.flush()
        self.rows += 1

    def close(self) -> None:
        if self._file:
            self._file.close()
            self._file = None
            log.info("saved %d row(s) to %s", self.rows, self.path)
