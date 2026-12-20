#!/usr/bin/env bash
# Recreate the weather simulator server environment (Linux; also works in Git Bash on Windows).
#
#   ./setup_env.sh venv  [DIR]    Python venv in DIR (default: .venv)
#                                 uses $PYTHON if set, else python3.13 / python3.12 / python3.11 / python3
#   ./setup_env.sh conda [NAME]   conda env NAME (default: weather_sim) from environment.yml
#
# Re-running replaces that environment. Needs Python >= 3.11 (pinned FastAPI / Uvicorn).
#   Ubuntu 24.04: python3 is 3.12 - also needs:  sudo apt install python3.12-venv
#   Ubuntu 22.04: python3 is 3.10 - use the conda option, or install python3.12 (deadsnakes PPA).
#
# Then run the server:
#   venv:  source .venv/bin/activate      conda: conda activate weather_sim
#          python server.py --host 0.0.0.0 --port 8000
set -euo pipefail
cd "$(dirname "$0")"

usage() { awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; exit "${1:-0}"; }

setup_venv() {
  local dir="${1:-.venv}" py="${PYTHON:-}"
  if [ -z "$py" ]; then
    for c in python3.13 python3.12 python3.11 python3 python; do
      if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
        py="$c"; break
      fi
    done
  fi
  if [ -z "$py" ] || ! "$py" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
    echo "error: needs Python >= 3.11 (found: $(${py:-python3} -V 2>&1 || echo none))." >&2
    echo "       Install python3.12, set PYTHON=/path/to/python3.12, or use: ./setup_env.sh conda" >&2
    exit 1
  fi

  # Only ever delete a directory that is itself a venv.
  if [ -e "$dir" ]; then
    if [ -f "$dir/pyvenv.cfg" ]; then rm -rf "$dir"
    else echo "error: $dir exists and is not a venv - not touching it." >&2; exit 1; fi
  fi

  echo "Creating venv $dir with $("$py" -V 2>&1) ($(command -v "$py"))"
  if ! "$py" -m venv "$dir"; then
    echo "error: venv failed. On Debian/Ubuntu install the venv package, e.g. sudo apt install python3.12-venv" >&2
    exit 1
  fi
  local bin="$dir/bin"; [ -d "$bin" ] || bin="$dir/Scripts"   # Scripts/ on Windows
  "$bin/python" -m pip install --upgrade pip
  "$bin/python" -m pip install -r requirements.txt
  echo
  echo "Done. Activate with:  source $bin/activate"
  echo "Then run:             python server.py --host 0.0.0.0 --port 8000"
}

setup_conda() {
  local name="${1:-weather_sim}"
  if ! command -v conda >/dev/null 2>&1; then
    echo "error: conda not found. Install Miniforge or Miniconda, or use: ./setup_env.sh venv" >&2
    exit 1
  fi
  if conda env list | awk '{print $1}' | grep -qx "$name"; then
    echo "Removing existing conda env $name"
    conda env remove -n "$name" -y >/dev/null 2>&1 || conda env remove -n "$name"
  fi
  echo "Creating conda env $name from environment.yml"
  conda env create -n "$name" -f environment.yml
  echo
  echo "Done. Activate with:  conda activate $name"
  echo "Then run:             python server.py --host 0.0.0.0 --port 8000"
}

case "${1:-}" in
  venv)  setup_venv "${2:-}" ;;
  conda) setup_conda "${2:-}" ;;
  -h|--help) usage 0 ;;
  *) usage 1 ;;
esac
