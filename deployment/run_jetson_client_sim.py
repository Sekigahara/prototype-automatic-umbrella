"""Jetson client against the weather simulator: fetch the latest reading every second and print it.

    python run_jetson_client_sim.py                                   # settings from config/jetson_client_sim.yaml
    python run_jetson_client_sim.py --config config/other.yaml
    python run_jetson_client_sim.py --base-url http://192.168.1.20:8000 --interval 0.5 --max-ticks 30
    python run_jetson_client_sim.py --record logs/run1.csv --log-level DEBUG

Command-line options override the YAML for this run only. Stop with Ctrl+C.
"""
import argparse
import logging
import sys
from pathlib import Path

from modules.config import DEFAULT_CONFIG, ClientConfig, ConfigError, describe
from modules.logging_setup import setup_logging
from modules.pipeline import AcquisitionPipeline
from modules.sinks import ConsoleReporter, CsvRecorder
from modules.sources import SimulatorSource


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="Fetch weather from the weather simulator at a fixed rate.")
    ap.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="YAML settings (default: %(default)s)")
    ap.add_argument("--base-url", help="override simulator.base_url")
    ap.add_argument("--interval", type=float, help="override acquisition.interval_s")
    ap.add_argument("--max-ticks", type=int, help="override acquisition.max_ticks")
    ap.add_argument("--record", type=Path, help="save readings to this CSV (enables record)")
    ap.add_argument("--log-level", choices=["DEBUG", "INFO", "WARNING", "ERROR"], help="override logging.level")
    return ap.parse_args()


def load_config(args: argparse.Namespace) -> ClientConfig:
    config = ClientConfig.load(args.config)
    return config.with_overrides(
        simulator={"base_url": args.base_url},
        acquisition={"interval_s": args.interval, "max_ticks": args.max_ticks},
        logging={"level": args.log_level},
        record={"enabled": True if args.record else None, "path": args.record},
    )


def main() -> int:
    args = parse_args()
    try:
        config = load_config(args)
    except ConfigError as e:
        print(f"config error: {e}", file=sys.stderr)
        return 2

    painter = setup_logging(config.logging)
    log = logging.getLogger("jetson_client")
    log.info("config: %s", config.source_file)
    for key, value in describe(config).items():
        log.debug("  %-32s %s", key, value)

    sinks = [ConsoleReporter(painter, config.logging.show_every_tick)]
    if config.record.enabled:
        sinks.append(CsvRecorder(config.record))

    pipeline = AcquisitionPipeline(SimulatorSource(config.simulator), sinks, config.acquisition, config.retry)
    stats = pipeline.run()
    return 0 if stats.errors == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
