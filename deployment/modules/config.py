"""Typed configuration loaded from YAML (deployment/config/*.yaml)."""
from dataclasses import dataclass, fields, is_dataclass, replace
from pathlib import Path
from typing import Any, Dict, Mapping, Optional, Type, TypeVar

import yaml

DEPLOYMENT_DIR = Path(__file__).resolve().parents[1]
DEFAULT_CONFIG = DEPLOYMENT_DIR / "config" / "jetson_client_sim.yaml"

T = TypeVar("T")


class ConfigError(ValueError):
    """The configuration file is missing, malformed or has invalid values."""


@dataclass(frozen=True)
class SimulatorConfig:
    base_url: str
    health_endpoint: str
    state_endpoint: str
    timeout_s: float

    def url(self, endpoint: str) -> str:
        return self.base_url.rstrip("/") + "/" + endpoint.lstrip("/")


@dataclass(frozen=True)
class AcquisitionConfig:
    interval_s: float
    max_ticks: Optional[int]
    stale_after_s: float
    expected_step_s: float
    jump_after_s: float


@dataclass(frozen=True)
class RetryConfig:
    initial_delay_s: float
    max_delay_s: float
    backoff_factor: float


@dataclass(frozen=True)
class LoggingConfig:
    level: str
    show_every_tick: bool
    color: str
    timestamp_format: str


@dataclass(frozen=True)
class RecordConfig:
    enabled: bool
    path: Path
    append: bool


@dataclass(frozen=True)
class ClientConfig:
    simulator: SimulatorConfig
    acquisition: AcquisitionConfig
    retry: RetryConfig
    logging: LoggingConfig
    record: RecordConfig
    source_file: Path

    @classmethod
    def load(cls, path: Path = DEFAULT_CONFIG) -> "ClientConfig":
        path = Path(path)
        if not path.is_file():
            raise ConfigError(f"config file not found: {path}")
        try:
            raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        except yaml.YAMLError as e:
            raise ConfigError(f"{path}: invalid YAML: {e}") from e
        if not isinstance(raw, dict):
            raise ConfigError(f"{path}: the top level must be a mapping")

        config = cls(
            simulator=_section(raw, "simulator", SimulatorConfig),
            acquisition=_section(raw, "acquisition", AcquisitionConfig),
            retry=_section(raw, "retry", RetryConfig),
            logging=_section(raw, "logging", LoggingConfig),
            record=_section(raw, "record", RecordConfig),
            source_file=path.resolve(),
        )
        config.validate()
        return config

    def with_overrides(self, **sections: Mapping[str, Any]) -> "ClientConfig":
        """Copy with some values replaced, e.g. with_overrides(acquisition={"interval_s": 0.5}).

        ``None`` values are ignored, so unset command-line options can be passed through as they are.
        """
        updated = {}
        for name, values in sections.items():
            current = getattr(self, name)
            changes = {k: v for k, v in values.items() if v is not None}
            if "path" in changes:
                changes["path"] = _resolve(changes["path"])
            updated[name] = replace(current, **changes) if changes else current
        config = replace(self, **updated)
        config.validate()
        return config

    def validate(self) -> None:
        s, a, r, lg = self.simulator, self.acquisition, self.retry, self.logging
        _check(s.base_url.startswith(("http://", "https://")), "simulator.base_url must start with http:// or https://")
        _check(s.timeout_s > 0, "simulator.timeout_s must be > 0")
        _check(a.interval_s > 0, "acquisition.interval_s must be > 0")
        _check(a.max_ticks is None or a.max_ticks > 0, "acquisition.max_ticks must be > 0 or null")
        _check(a.stale_after_s > 0, "acquisition.stale_after_s must be > 0")
        _check(a.expected_step_s > 0, "acquisition.expected_step_s must be > 0")
        _check(a.jump_after_s > a.expected_step_s, "acquisition.jump_after_s must be > expected_step_s")
        _check(0 < r.initial_delay_s <= r.max_delay_s, "retry: need 0 < initial_delay_s <= max_delay_s")
        _check(r.backoff_factor >= 1, "retry.backoff_factor must be >= 1")
        _check(lg.level.upper() in ("DEBUG", "INFO", "WARNING", "ERROR"), "logging.level must be DEBUG, INFO, WARNING or ERROR")
        _check(lg.color in ("auto", "always", "never"), "logging.color must be auto, always or never")


def _section(raw: Mapping[str, Any], name: str, kind: Type[T]) -> T:
    """Build one dataclass section; every field must be present in the YAML (no hidden defaults)."""
    values = raw.get(name)
    if not isinstance(values, dict):
        raise ConfigError(f"missing section '{name}'")
    expected = {f.name for f in fields(kind)}
    missing = sorted(expected - set(values))
    unknown = sorted(set(values) - expected)
    if missing:
        raise ConfigError(f"section '{name}' is missing {missing}")
    if unknown:
        raise ConfigError(f"section '{name}' has unknown keys {unknown}")
    values = dict(values)
    if "path" in values:
        values["path"] = _resolve(values["path"])
    try:
        return kind(**values)
    except TypeError as e:
        raise ConfigError(f"section '{name}': {e}") from e


def _resolve(path: Any) -> Path:
    p = Path(path)
    return p if p.is_absolute() else DEPLOYMENT_DIR / p


def _check(ok: bool, message: str) -> None:
    if not ok:
        raise ConfigError(message)


def describe(config: Any, prefix: str = "") -> Dict[str, Any]:
    """Flat {"section.key": value} view of a config, for printing."""
    out: Dict[str, Any] = {}
    for f in fields(config):
        value = getattr(config, f.name)
        key = f"{prefix}{f.name}"
        if is_dataclass(value):
            out.update(describe(value, key + "."))
        elif f.name != "source_file":
            out[key] = value
    return out
