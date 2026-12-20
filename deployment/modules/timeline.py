"""Tracks the simulated time across fetches: new minute, repeat, skipped minutes, jumps back, stale data."""
from dataclasses import dataclass
from enum import Enum
from typing import Optional

from .reading import WeatherReading


class ReadingStatus(Enum):
    FIRST = "first"          # first reading of this run
    NEW = "new"              # exactly one step after the previous reading
    SKIPPED = "skipped"      # moved forward by more than one step (readings in between were not fetched)
    JUMP = "jump"            # moved forward too far to be missed readings (simulator clock was changed)
    REPEAT = "repeat"        # same simulated time as the previous fetch
    BACKWARD = "backward"    # simulated time went back (simulator reset or clock changed)


@dataclass(frozen=True)
class TimelineUpdate:
    status: ReadingStatus
    step_s: Optional[float]          # simulated seconds since the previous reading
    skipped_steps: int               # readings missed between this one and the previous one
    stale_for_s: float               # wall-clock seconds the simulated time has not moved
    is_stale: bool                   # stale_for_s passed the threshold


class Timeline:
    """Classifies each fetched reading against the previous one."""

    def __init__(self, expected_step_s: float, stale_after_s: float, jump_after_s: float) -> None:
        self._step = expected_step_s
        self._jump_after = jump_after_s
        self._stale_after = stale_after_s
        self._last: Optional[WeatherReading] = None
        self._last_change_at: Optional[float] = None

    def update(self, reading: WeatherReading, now: float) -> TimelineUpdate:
        """``now`` is a monotonic wall-clock time in seconds."""
        previous, self._last = self._last, reading
        if previous is None:
            self._last_change_at = now
            return TimelineUpdate(ReadingStatus.FIRST, None, 0, 0.0, False)

        step = (reading.timestamp - previous.timestamp).total_seconds()
        if step == 0:
            stale_for = now - (self._last_change_at if self._last_change_at is not None else now)
            return TimelineUpdate(ReadingStatus.REPEAT, 0.0, 0, stale_for, stale_for >= self._stale_after)

        self._last_change_at = now
        if step < 0:
            return TimelineUpdate(ReadingStatus.BACKWARD, step, 0, 0.0, False)
        if step > self._jump_after:
            return TimelineUpdate(ReadingStatus.JUMP, step, 0, 0.0, False)
        skipped = max(0, round(step / self._step) - 1)
        status = ReadingStatus.NEW if skipped == 0 else ReadingStatus.SKIPPED
        return TimelineUpdate(status, step, skipped, 0.0, False)
