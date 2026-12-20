"""Data passed from the pipeline to its sinks."""
from dataclasses import dataclass
from datetime import datetime

from .reading import WeatherReading
from .timeline import TimelineUpdate


@dataclass(frozen=True)
class Tick:
    """One successful fetch."""

    number: int                  # 1, 2, 3, ... counts every fetch attempt of the run
    fetched_at: datetime         # wall-clock time of the fetch
    reading: WeatherReading
    update: TimelineUpdate
