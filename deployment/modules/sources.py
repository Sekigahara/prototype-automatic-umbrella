"""Where readings come from. The pipeline only knows the WeatherSource interface, so the
simulator can later be swapped for the live sensors on site without touching the pipeline."""
import logging
from abc import ABC, abstractmethod
from typing import Any, Dict, Optional

import requests

from .config import SimulatorConfig
from .reading import ReadingError, WeatherReading

log = logging.getLogger(__name__)


class SourceUnavailable(ConnectionError):
    """The source cannot be reached right now (worth retrying)."""


class WeatherSource(ABC):
    """A source of weather readings."""

    @property
    @abstractmethod
    def name(self) -> str:
        """Short description for the log."""

    @abstractmethod
    def check(self) -> Dict[str, Any]:
        """Check the source is reachable; returns its status. Raises SourceUnavailable."""

    @abstractmethod
    def fetch(self) -> Optional[WeatherReading]:
        """The latest reading, or None when the source has no data yet.

        Raises SourceUnavailable when it cannot be reached, ReadingError on a malformed reading.
        """

    def close(self) -> None:
        """Release connections."""


class SimulatorSource(WeatherSource):
    """Polls the weather simulator server (weather-simulator/server.py) over HTTP."""

    def __init__(self, config: SimulatorConfig, session: Optional[requests.Session] = None) -> None:
        self._config = config
        self._session = session or requests.Session()   # keep-alive: one connection for every poll

    @property
    def name(self) -> str:
        return f"weather simulator at {self._config.base_url}"

    def check(self) -> Dict[str, Any]:
        response = self._get(self._config.health_endpoint)
        if response.status_code != 200:
            raise SourceUnavailable(f"health check returned HTTP {response.status_code}")
        return response.json()

    def fetch(self) -> Optional[WeatherReading]:
        response = self._get(self._config.state_endpoint)
        if response.status_code == 404:
            return None                                  # no simulator page has sent weather yet
        if response.status_code != 200:
            raise SourceUnavailable(f"{self._config.state_endpoint} returned HTTP {response.status_code}")
        try:
            payload = response.json()
        except ValueError as e:
            raise ReadingError(f"response is not JSON: {e}") from e
        log.debug("raw reading: %s", payload)
        return WeatherReading.from_payload(payload)

    def close(self) -> None:
        self._session.close()

    def _get(self, endpoint: str) -> requests.Response:
        url = self._config.url(endpoint)
        try:
            return self._session.get(url, timeout=self._config.timeout_s)
        except requests.RequestException as e:
            raise SourceUnavailable(f"{url}: {type(e).__name__}") from e
