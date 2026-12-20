"""Jetson client runtime: fetch weather readings from a source (the weather simulator for now)
and hand them to sinks (terminal, CSV; later preprocessing, inference and the motor)."""
from .config import ClientConfig, ConfigError
from .pipeline import AcquisitionPipeline
from .reading import ReadingError, WeatherReading
from .sinks import ConsoleReporter, CsvRecorder, ReadingSink
from .sources import SimulatorSource, SourceUnavailable, WeatherSource

__all__ = [
    "ClientConfig", "ConfigError", "AcquisitionPipeline", "ReadingError", "WeatherReading",
    "ConsoleReporter", "CsvRecorder", "ReadingSink", "SimulatorSource", "SourceUnavailable", "WeatherSource",
]
