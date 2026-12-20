# Deployment: Jetson client (simulator input)

Fetches the latest weather reading from the weather simulator server once per second
and prints what happens on the terminal. This is the data-input stage; preprocessing,
the HMM and the canopy decision are added on top of it later.

## Run

```bash
conda activate weather_env          # same env as the inference pipeline
pip install -r requirements.txt     # PyYAML, requests
python run_jetson_client_sim.py
```

The simulator server must be running (`weather-simulator/server.py`) with its page open
in a browser, because the page produces the weather.

Command-line options override the YAML for one run:

| Option | Overrides |
|---|---|
| `--config PATH` | which YAML file to load (default `config/jetson_client_sim.yaml`) |
| `--base-url URL` | `simulator.base_url` |
| `--interval S` | `acquisition.interval_s` |
| `--max-ticks N` | `acquisition.max_ticks` |
| `--record` | `record.enabled` (writes a CSV to `record.path`) |
| `--log-level LEVEL` | `logging.level` (`DEBUG` also prints the raw JSON) |

Stop with Ctrl+C; a summary line is printed on exit.

## Layout

```
run_jetson_client_sim.py   entry point: reads config, wires the parts, runs
config/                    all settings (YAML)
modules/
  config.py                YAML -> validated, typed config objects
  reading.py               WeatherReading (one simulator message)
  sources.py               WeatherSource interface, SimulatorSource (HTTP)
  timeline.py              classifies each reading: first / new / skipped / jump / repeat / back
  pipeline.py              fixed-rate loop, retry with backoff, statistics
  sinks.py                 ConsoleReporter (terminal), CsvRecorder
  logging_setup.py         terminal log format and colours
  events.py                Tick: what one fetch produced
```

New stages plug in as another `ReadingSink` (receives every `Tick`) or another
`WeatherSource` (for example real sensors instead of the simulator).
