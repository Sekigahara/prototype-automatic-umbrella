"""One weather reading as received from the weather simulator."""
from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Any, Dict, Mapping, Optional


class ReadingError(ValueError):
    """A simulator message that is not a valid weather reading."""


@dataclass(frozen=True)
class WeatherReading:
    """Sensor values plus the simulator's context. Field names match the inference pipeline."""

    timestamp: datetime          # simulated time (timezone-aware, KST)
    temperature: float           # deg C
    humidity: float              # %
    wind_speed: float            # m/s
    rain_flag: int               # 1 while raining, else 0
    illuminance: Optional[float] = None   # lx
    situation: Optional[str] = None       # weather situation playing in the simulator, None = normal weather
    canopy: Optional[str] = None          # canopy state on the simulator screen: deploy | fold
    canopy_reason: Optional[str] = None

    REQUIRED = ("timestamp", "temperature", "humidity", "wind_speed", "rain_flag")

    @classmethod
    def from_payload(cls, payload: Mapping[str, Any]) -> "WeatherReading":
        if not isinstance(payload, Mapping):
            raise ReadingError(f"expected a JSON object, got {type(payload).__name__}")
        missing = [k for k in cls.REQUIRED if payload.get(k) is None]
        if missing:
            raise ReadingError(f"reading is missing {missing}")
        try:
            return cls(
                timestamp=datetime.fromisoformat(str(payload["timestamp"])),
                temperature=float(payload["temperature"]),
                humidity=float(payload["humidity"]),
                wind_speed=float(payload["wind_speed"]),
                rain_flag=int(payload["rain_flag"]),
                illuminance=_optional_float(payload.get("illuminance")),
                situation=payload.get("situation"),
                canopy=payload.get("canopy"),
                canopy_reason=payload.get("canopy_reason"),
            )
        except (TypeError, ValueError) as e:
            raise ReadingError(f"invalid reading: {e}") from e

    @property
    def is_raining(self) -> bool:
        return self.rain_flag > 0

    def to_row(self) -> Dict[str, Any]:
        row = asdict(self)
        row["timestamp"] = self.timestamp.isoformat()
        return row


def _optional_float(value: Any) -> Optional[float]:
    return None if value is None else float(value)
