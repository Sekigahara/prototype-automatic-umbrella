/* ============================================================
 * 실시간 연결 — server.py 로 열었을 때만 작동 (파일을 직접 열면 꺼짐)
 * ------------------------------------------------------------
 * ws://<서버>/ws/simulator 에 연결해
 *   보냄: 모의 기상값 (새 모의 1분마다, 시계가 멈춰 있으면 약 1초마다 같은 시각으로)
 *         필드 이름은 추론 파이프라인의 입력과 같음: timestamp, temperature, humidity, wind_speed, rain_flag
 *   받음: 명령 {action: situation | clock | reset | auto | pause | resume}
 * 연결이 끊기면 2초마다 다시 연결합니다. 메시지 형식은 server.py 머리말 참고.
 * ============================================================ */
window.WS = window.WS || {};

(function () {
  'use strict';
  WS.live = { state: 'off' };   // off(파일로 열림) | connecting | open | closed
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;

  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/simulator';
  const p2 = n => String(n).padStart(2, '0');
  let sock = null, lastMinute = null, lastMonth = null, day = 0, lastSent = 0;

  /* 모의 시각 → 연속된 타임스탬프 (KST). 자정을 넘으면 날짜가 하루 늘고, 월을 바꾸면 그 달 1일로 */
  function timestamp(month, minute) {
    if (month !== lastMonth) { day = 0; lastMonth = month; }
    else if (lastMinute != null && minute < lastMinute - 720) day++;
    const d = new Date(Date.UTC(new Date().getFullYear(), month - 1, 1 + day));
    return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}T${p2(Math.floor(minute / 60))}:${p2(minute % 60)}:00+09:00`;
  }

  let lastVals = null;
  function send(month, minute, v, isNew, S) {
    sock.send(JSON.stringify({
      type: 'weather', timestamp: timestamp(month, minute), new_minute: isNew,
      temperature: +v.temp.toFixed(2), humidity: +v.rh.toFixed(1), wind_speed: +v.wind.toFixed(2),
      rain_flag: v.rain ? 1 : 0, illuminance: Math.round(v.lux),
      month, minute,
      situation: S.run.kind === 'situ' ? S.run.id : null,
      canopy: S.ctrl.canopy, canopy_reason: S.ctrl.canopyReason
    }));
    lastMinute = minute;
  }

  function tick() {
    const api = window.__weatherSim;
    if (!api || !sock || sock.readyState !== 1) return;
    const S = api.S, month = S.clock.month, minute = Math.floor(S.clock.min) % 1440, now = performance.now();
    const cur = { temp: S.w.temp, rh: S.w.rh, wind: S.w.wind, rain: S.w.rain, lux: S.w.luxNow };
    const sameRun = lastMinute != null && month === lastMonth;
    const steps = sameRun ? (minute - lastMinute + 1440) % 1440 : 1;
    if (steps === 0) {                       // 같은 모의 분: 약 1초마다 현재 값으로 갱신
      if (now - lastSent >= 1000) { send(month, minute, cur, false, S); lastSent = now; lastVals = cur; }
    } else if (steps > 120 || !lastVals || !sameRun) {   // 처음 · 월/시각을 크게 바꿈 → 이어 붙이지 않음
      lastMinute = null; send(month, minute, cur, true, S); lastSent = now; lastVals = cur;
    } else {                                  // 건너뛴 모의 분은 직선으로 채워 1분마다 한 개씩
      const a = lastVals;
      for (let i = 1; i <= steps; i++) {
        const u = i / steps, L = (x, y) => x + (y - x) * u;
        send(month, (lastMinute + 1) % 1440, { temp: L(a.temp, cur.temp), rh: L(a.rh, cur.rh), wind: L(a.wind, cur.wind),
          rain: u < 0.5 ? a.rain : cur.rain, lux: L(a.lux, cur.lux) }, true, S);
      }
      lastSent = now; lastVals = cur;
    }
  }

  function run(cmd) {
    const api = window.__weatherSim;
    let ok = true;
    switch (cmd.action) {
      case 'situation': ok = api.startSituation(cmd.id); break;
      case 'clock': api.setClock(cmd.month, Math.round((cmd.hour == null ? 12 : cmd.hour) * 60)); break;
      case 'reset': api.resetAll(); break;
      case 'auto': api.startAuto(); break;
      case 'pause': api.S.paused = true; break;
      case 'resume': api.S.paused = false; break;
      default: ok = false;
    }
    sock.send(JSON.stringify({ type: 'ack', action: cmd.action, id: cmd.id || null, ok: ok !== false }));
  }

  function connect() {
    WS.live.state = 'connecting';
    sock = new WebSocket(url);
    sock.onopen = () => { WS.live.state = 'open'; lastSent = 0; };
    sock.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m && m.type === 'command' && window.__weatherSim) run(m);
    };
    sock.onclose = () => { WS.live.state = 'closed'; sock = null; setTimeout(connect, 2000); };
    sock.onerror = () => { /* onclose 가 이어서 불림 */ };
  }

  /* 상단 배지: 연결 상태 (언어는 앱이 정한 <html lang> 을 따름) */
  function badge() {
    const el = document.getElementById('badgeLive');
    if (!el) return;
    el.hidden = false;
    el.dataset.tone = WS.live.state === 'open' ? 'ok' : 'warn';
    el.textContent = WS.t(document.documentElement.lang || 'ko', WS.live.state === 'open' ? 'live.open' : 'live.closed');
  }

  connect();
  setInterval(tick, 100);
  setInterval(badge, 500);
})();
