"""Terminal logging: timestamps, levels and optional colours."""
import logging
import os
import sys

from .config import LoggingConfig

RESET = "\033[0m"
COLORS = {
    "grey": "\033[90m", "red": "\033[91m", "green": "\033[92m", "yellow": "\033[93m",
    "blue": "\033[94m", "magenta": "\033[95m", "cyan": "\033[96m", "bold": "\033[1m",
}
LEVEL_COLORS = {logging.DEBUG: "grey", logging.WARNING: "yellow", logging.ERROR: "red", logging.CRITICAL: "red"}


def use_color(mode: str, stream=sys.stdout) -> bool:
    if mode == "always":
        return True
    if mode == "never" or os.environ.get("NO_COLOR"):
        return False
    return hasattr(stream, "isatty") and stream.isatty()


class Painter:
    """Wraps text in ANSI colours, or does nothing when colours are off."""

    def __init__(self, enabled: bool) -> None:
        self.enabled = enabled

    def __call__(self, text: str, color: str) -> str:
        return f"{COLORS[color]}{text}{RESET}" if self.enabled and color in COLORS else text


class _Formatter(logging.Formatter):
    def __init__(self, timestamp_format: str, painter: Painter) -> None:
        super().__init__(datefmt=timestamp_format)
        self._paint = painter

    def format(self, record: logging.LogRecord) -> str:
        time = self.formatTime(record, self.datefmt)
        level = f"{record.levelname:<7}"
        message = record.getMessage()
        if record.exc_info:
            message += "\n" + self.formatException(record.exc_info)
        color = LEVEL_COLORS.get(record.levelno)
        if color:
            level, message = self._paint(level, color), self._paint(message, color)
        return f"{self._paint(time, 'grey')} {level} {message}"


def setup_logging(config: LoggingConfig) -> Painter:
    """Configure the root logger from the config; returns the painter the reporters should use."""
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")   # degree signs on Windows consoles
    painter = Painter(use_color(config.color))
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(_Formatter(config.timestamp_format, painter))
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(config.level.upper())
    for noisy in ("urllib3", "requests"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    return painter
