"""Weather simulator server: serves the simulator page and a real-time channel.

Environment: conda env weather_sim (Python 3.12), separate from the pipeline's weather_env.
    conda env create -f environment.yml      # once
    conda activate weather_sim

Run:
    python server.py                          # then open http://127.0.0.1:8000 in a browser
    python server.py --port 8080
    python server.py --open --month 7 --hour 14   # also open the browser, starting at July, 14:00
    python server.py --host 0.0.0.0           # reachable from other machines on the network

Endpoints (Swagger UI: http://127.0.0.1:8000/docs - it lists the HTTP endpoints; the WebSockets are described there in text)
    GET  /                 simulator page (smart-canopy/index.html and its files)
    GET  /api/health       {"ok": true, "simulators": n, "listeners": n}
    GET  /api/state        latest weather message from the simulator page (404 before the first one)
    POST /api/command      drive the simulator page, e.g. {"action": "situation", "id": "rain"}
    WS   /ws/simulator     the simulator page connects here: sends weather, receives commands
    WS   /ws/listen        any other client: receives every weather message live, may send commands

Weather message (sent by the page, field names match the inference pipeline's readings):
    {"type": "weather", "timestamp": "2026-07-01T14:03:00+09:00", "new_minute": true,
     "temperature": 31.2, "humidity": 58.0, "wind_speed": 2.6, "rain_flag": 0, "illuminance": 99000,
     "month": 7, "minute": 843, "situation": "heatwave", "canopy": "fold", "canopy_reason": "clear"}
    One message per new simulated minute (new_minute true); when the simulated clock is still,
    a refresh about once a second with the same timestamp (new_minute false).

Commands (POST /api/command or a JSON message on either WebSocket):
    {"action": "situation", "id": "rain"}     rain | heavy | heatwave | tropical | freezing | dry | windy
    {"action": "clock", "month": 7, "hour": 14}
    {"action": "reset"} | {"action": "auto"} | {"action": "pause"} | {"action": "resume"}
"""
import argparse
import json
import threading
import webbrowser
from pathlib import Path
from typing import Any, Dict, Literal, Optional, Set

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

SIM_DIR = Path(__file__).resolve().parent / "smart-canopy"
SITUATIONS = {"rain", "heavy", "heatwave", "tropical", "freezing", "dry", "windy"}
ACTIONS = {"situation", "clock", "reset", "auto", "pause", "resume"}


def check_command(cmd: Any) -> Dict[str, Any]:
    """Return the command if it is valid, otherwise raise ValueError with the reason."""
    if not isinstance(cmd, dict) or cmd.get("action") not in ACTIONS:
        raise ValueError(f"action must be one of {sorted(ACTIONS)}")
    if cmd["action"] == "situation" and cmd.get("id") not in SITUATIONS:
        raise ValueError(f"id must be one of {sorted(SITUATIONS)}")
    if cmd["action"] == "clock":
        month, hour = cmd.get("month"), cmd.get("hour", 12)
        if not (isinstance(month, int) and 1 <= month <= 12):
            raise ValueError("month must be an integer 1-12")
        if not (isinstance(hour, (int, float)) and 0 <= hour < 24):
            raise ValueError("hour must be a number 0-23")
    return {"type": "command", **cmd}


class Hub:
    """Keeps the connected simulator pages and listeners, and the latest weather."""

    def __init__(self) -> None:
        self.simulators: Set[WebSocket] = set()
        self.listeners: Set[WebSocket] = set()
        self.latest: Optional[Dict[str, Any]] = None

    @staticmethod
    async def _send_all(targets: Set[WebSocket], msg: Dict[str, Any]) -> int:
        sent = 0
        for ws in list(targets):
            try:
                await ws.send_json(msg)
                sent += 1
            except Exception:
                targets.discard(ws)
        return sent

    async def from_simulator(self, msg: Dict[str, Any]) -> None:
        if msg.get("type") == "weather":
            self.latest = msg
        await self._send_all(self.listeners, msg)

    async def command(self, cmd: Dict[str, Any]) -> int:
        """Forward a checked command to every simulator page; returns how many got it."""
        return await self._send_all(self.simulators, check_command(cmd))


# ---------- Schemas (shown in Swagger at /docs) ----------
class Weather(BaseModel):
    """One simulated reading. Field names match the inference pipeline's readings."""
    model_config = ConfigDict(extra="allow", json_schema_extra={"example": {
        "type": "weather", "timestamp": "2026-07-01T14:30:00+09:00", "new_minute": True,
        "temperature": 28.09, "humidity": 66.6, "wind_speed": 2.37, "rain_flag": 1, "illuminance": 24253,
        "month": 7, "minute": 870, "situation": "rain", "canopy": "deploy", "canopy_reason": "rain"}})
    type: Literal["weather"] = "weather"
    timestamp: str = Field(description="Simulated time, KST (ISO 8601). Advances by 60 s per simulated minute")
    new_minute: bool = Field(description="True for a new simulated minute; False for a ~1 s refresh of the same minute")
    temperature: float = Field(description="Air temperature, °C")
    humidity: float = Field(description="Relative humidity, %")
    wind_speed: float = Field(description="Wind speed, m/s")
    rain_flag: int = Field(description="1 while raining, else 0")
    illuminance: int = Field(description="Illuminance, lx (from sun height and clouds)")
    month: int = Field(description="Simulated month 1-12")
    minute: int = Field(description="Simulated minute of the day 0-1439")
    situation: Optional[str] = Field(None, description="Active weather situation, or null for normal weather")
    canopy: Literal["deploy", "fold"]
    canopy_reason: str = Field(description="rain | wind | clear")


class Command(BaseModel):
    """Drives the simulator page. Which fields are needed depends on the action."""
    model_config = ConfigDict(json_schema_extra={"examples": [
        {"action": "situation", "id": "rain"}, {"action": "clock", "month": 7, "hour": 14},
        {"action": "reset"}, {"action": "auto"}, {"action": "pause"}, {"action": "resume"}]})
    action: Literal["situation", "clock", "reset", "auto", "pause", "resume"]
    id: Optional[Literal["rain", "heavy", "heatwave", "tropical", "freezing", "dry", "windy"]] = Field(
        None, description="For action=situation")
    month: Optional[int] = Field(None, ge=1, le=12, description="For action=clock")
    hour: Optional[float] = Field(None, ge=0, lt=24, description="For action=clock (default 12)")


class Health(BaseModel):
    ok: bool
    simulators: int = Field(description="Connected simulator pages")
    listeners: int = Field(description="Connected /ws/listen clients")


class CommandResult(BaseModel):
    ok: bool
    delivered: int = Field(description="Simulator pages that received the command")


DESCRIPTION = """
Serves the weather simulator page at **/** and a real-time channel.

## Real time (WebSocket) - not callable from this page
Swagger/OpenAPI cannot describe WebSockets, so they are listed here.

| Endpoint | Who connects | Receives | May send |
|---|---|---|---|
| `ws://<host>:<port>/ws/listen` | your program (model, logger, dashboard) | the latest reading on connect, then every **Weather** message live, plus `ack` / `command_result` / `error` | a **Command** as JSON |
| `ws://<host>:<port>/ws/simulator` | the simulator page (js/live.js) | commands | Weather messages |

Weather arrives once per simulated minute (`new_minute: true`, timestamps 60 s apart); while the simulated
clock is still, a refresh about once a second (`new_minute: false`, same timestamp).

```python
import asyncio, json, websockets
async def main():
    async with websockets.connect("ws://127.0.0.1:8000/ws/listen") as ws:
        await ws.send(json.dumps({"action": "situation", "id": "rain"}))
        async for text in ws:
            print(json.loads(text))
asyncio.run(main())
```
"""

hub = Hub()
app = FastAPI(title="Weather Simulator", version="0.1", description=DESCRIPTION)


@app.get("/api/health", response_model=Health, tags=["status"])
async def health() -> Dict[str, Any]:
    """Server status and how many pages / listeners are connected."""
    return {"ok": True, "simulators": len(hub.simulators), "listeners": len(hub.listeners)}


@app.get("/api/state", response_model=Weather, tags=["status"],
         responses={404: {"description": "No simulator page has sent weather yet"}})
async def state() -> Dict[str, Any]:
    """The latest reading sent by the simulator page (a snapshot; use /ws/listen for a live stream)."""
    if hub.latest is None:
        raise HTTPException(404, "no weather yet - open the simulator page")
    return hub.latest


@app.post("/api/command", response_model=CommandResult, tags=["control"],
          responses={409: {"description": "No simulator page is connected"}})
async def command(cmd: Command) -> Dict[str, Any]:
    """Send a command to every connected simulator page."""
    try:
        delivered = await hub.command(cmd.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(422, str(e))
    if not delivered:
        raise HTTPException(409, "no simulator page is connected")
    return {"ok": True, "delivered": delivered}


async def _receive_json(ws: WebSocket) -> Optional[Dict[str, Any]]:
    try:
        msg = json.loads(await ws.receive_text())
    except (ValueError, TypeError):
        await ws.send_json({"type": "error", "error": "messages must be JSON objects"})
        return None
    return msg if isinstance(msg, dict) else None


@app.websocket("/ws/simulator")
async def ws_simulator(ws: WebSocket) -> None:
    await ws.accept()
    hub.simulators.add(ws)
    try:
        while True:
            msg = await _receive_json(ws)
            if msg is not None:
                await hub.from_simulator(msg)
    except WebSocketDisconnect:
        pass
    finally:
        hub.simulators.discard(ws)


@app.websocket("/ws/listen")
async def ws_listen(ws: WebSocket) -> None:
    await ws.accept()
    hub.listeners.add(ws)
    if hub.latest is not None:
        await ws.send_json(hub.latest)
    try:
        while True:
            msg = await _receive_json(ws)
            if msg is None:
                continue
            try:
                delivered = await hub.command(msg)
                await ws.send_json({"type": "command_result", "ok": delivered > 0, "delivered": delivered})
            except ValueError as e:
                await ws.send_json({"type": "error", "error": str(e)})
    except WebSocketDisconnect:
        pass
    finally:
        hub.listeners.discard(ws)


# Last, so the /api and /ws routes above take precedence over the files.
app.mount("/", StaticFiles(directory=SIM_DIR, html=True), name="simulator")


def main() -> None:
    import uvicorn

    ap = argparse.ArgumentParser(description="Weather simulator server")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--open", action="store_true", help="open the page in the default browser")
    ap.add_argument("--month", type=int, help="starting month 1-12 (for the printed / opened address)")
    ap.add_argument("--hour", type=float, help="starting hour 0-23 (for the printed / opened address)")
    a = ap.parse_args()

    query = "&".join(f"{k}={v:g}" for k, v in (("month", a.month), ("hour", a.hour)) if v is not None)
    shown = "127.0.0.1" if a.host in ("0.0.0.0", "::") else a.host
    url = f"http://{shown}:{a.port}/" + (f"?{query}" if query else "")
    print(f"Weather simulator: {url}   (Ctrl+C to stop)")
    if a.open:
        threading.Timer(1.2, webbrowser.open, args=(url,)).start()
    uvicorn.run(app, host=a.host, port=a.port, log_level="warning")


if __name__ == "__main__":
    main()
