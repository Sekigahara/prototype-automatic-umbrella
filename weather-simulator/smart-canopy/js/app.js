/* ============================================================
 * 날씨 시뮬레이터 — 진행·제어·화면 갱신
 * ============================================================ */
(function () {
  'use strict';
  const WS = window.WS;
  const $ = id => document.getElementById(id);
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const approach = (v, target, step) => v < target ? Math.min(target, v + step) : Math.max(target, v - step);

  /* ---------- 저장값 ---------- */
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('weatherSim.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('weatherSim.' + k, JSON.stringify(v)); } catch (e) { /* 저장 불가 환경 */ } }
  };
  const params = new URLSearchParams(location.search);

  // 저장된 설정은 형식 버전이 같을 때만 사용 (형식이 다른 이전 저장값은 버림)
  const savedCfg = LS.get('config', null);
  let cfg = Object.assign({}, WS.DEFAULT_CONFIG, savedCfg && savedCfg._v === WS.CONFIG_VERSION ? savedCfg : {});
  delete cfg._v;
  if (WS.validateConfig(cfg).length) cfg = Object.assign({}, WS.DEFAULT_CONFIG);
  let lang = params.get('lang') || LS.get('lang', 'ko');
  const timeScale = clamp(parseFloat(params.get('speed') || '1') || 1, 0.1, 8); // 테스트용 배속

  const t = (k, v) => WS.t(lang, k, v);
  const fmt = {
    temp: v => v.toFixed(1),
    signed: (v, d) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d),
    rh: v => String(Math.round(v)),
    wind: v => v.toFixed(1),
    lux: v => {
    const n = v >= 10000 ? Math.round(v / 1000) * 1000 : v >= 1000 ? Math.round(v / 100) * 100 : Math.round(v);
      return n.toLocaleString('en-US');
    }
  };

  /* ---------- 모의 시각 (월·시각) ---------- */
  const wrapMonth = m => ((Math.round(m) - 1) % 12 + 12) % 12 + 1;
  const wrapMin = m => ((m % 1440) + 1440) % 1440;
  const savedClock = LS.get('clock', {}) || {};
  const pMonth = parseInt(params.get('month'), 10), pHour = parseFloat(params.get('hour'));
  const clock = {
    month: wrapMonth(isFinite(pMonth) ? pMonth : (savedClock.month || WS.DEFAULT_CLOCK.month)),
    min: isFinite(pHour) ? wrapMin(pHour * 60) : (typeof savedClock.min === 'number' ? wrapMin(savedClock.min) : WS.DEFAULT_CLOCK.min),
    flow: params.get('flow') === '1' || (params.get('flow') !== '0' && savedClock.flow === true)
  };
  const saveClock = () => LS.set('clock', { month: clock.month, min: Math.floor(clock.min), flow: clock.flow });
  const monthName = () => t('month.' + clock.month);
  const seasonName = () => t('season.' + WS.season(clock.month));

  /* ---------- 난수 (상황 재현의 사례 차이 · 짧은 변동) ---------- */
  const seedParam = parseInt(params.get('seed'), 10);
  const rnd = WS.makeRng(isFinite(seedParam) ? seedParam : (Math.random() * 4294967296) >>> 0);
  const zParam = params.has('z') ? clamp(parseFloat(params.get('z')) || 0, -1, 1) : null; // ?z=0 → 늘 중앙값 패턴

  /* ---------- 상태 ---------- */
  const idleRun = () => ({ kind: 'idle', id: null, t: 0, dur: 0, plan: null, el: 0, idx: 0, done: false });
  const base0 = WS.baseline(clock.month, clock.min);
  const S = {
    time: 0, paused: false, clock,
    w: { rain: false, temp: base0.t, rh: base0.rh, wind: base0.w, lux: 1000, luxNow: 1000 },
    base: base0, anom: { t: 0, rh: 0, w: 0 },
    noise: { t: 0, rh: 0, w: 0 },   // 짧은 변동 (모의 시간이 흐를 때만 변함)
    carry: { t: 0, rh: 0, w: 0 },   // 상황이 바뀔 때 값이 튀지 않도록 잠시 남겨 두는 차이
    vis: { cloud: 0.1, rainVis: 0, wet: 0, dim: 0, night: 0, heat: 0, shadow: 1 },
    ramps: {},
    run: idleRun(),
    play: 'manual', story: null,
    ctrl: { canopy: 'fold', light: false, windActive: false, canopyReason: 'clear', lightReason: 'bright' },
    live: null, pend: {},
    canopyP: 0, lightLevel: 0,
    flow: { reachedAt: null, decidedAt: null, target: null },
    caption: { key: 'cap.idle', vars: null }, captionHold: -1, captionNext: null,
    lightFocusUntil: -1, lightDir: null,
    person: { x: 250, dir: 1, phase: 0, moving: true, pose: 'walk', spot: null }
  };

  /* ---------- 값 램프 ---------- */
  function getVal(k) { return k in S.w ? S.w[k] : S.vis[k]; }
  function putVal(k, v) { if (k in S.w) S.w[k] = v; else S.vis[k] = v; }
  function setRamp(k, to, dur) { S.ramps[k] = { from: getVal(k), to, t0: S.time, dur: Math.max(0.001, dur) }; }
  function updateRamps() {
    for (const k in S.ramps) {
      const r = S.ramps[k];
      let u = clamp((S.time - r.t0) / r.dur);
      const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
      const s = u > 0 && u < 1 ? (0.35 * u + 0.65 * e) : u;
      let v;
      if (k === 'lux') v = Math.exp(Math.log(Math.max(1, r.from)) + (Math.log(Math.max(1, r.to)) - Math.log(Math.max(1, r.from))) * s);
      else v = r.from + (r.to - r.from) * s;
      putVal(k, v);
      if (u >= 1) delete S.ramps[k];
    }
  }

  /* ---------- 자막 ---------- */
  function setCaption(key, vars, hold) {
    if (!hold && S.time < S.captionHold) { S.captionNext = { key, vars, at: S.time }; return; }
    const prev = S.caption;
    S.caption = { key, vars: vars || null, at: S.time };
    if (hold) {
      S.captionHold = S.time + hold;
      // 방금(1초 안) 나온 상황 자막을 판단 자막이 덮으면, 판단 자막이 끝난 뒤 다시 보여 줌
      S.captionNext = prev && prev.key !== key && S.time - (prev.at || -9) < 1 ? prev : null;
    }
  }
  function captionTick() {
    if (S.captionNext && S.time >= S.captionHold) { S.caption = S.captionNext; S.captionNext = null; }
  }

  /* ---------- 날씨 상황 진행 ----------
     값 = 평년(월·시각 중앙값) + 상황 편차(KMA 사례 패턴) + 짧은 변동 → 그 달 관측 범위로 제한 */
  function weatherTarget() {
    const r = S.run, b = WS.baseline(clock.month, clock.min);
    let a = { t: 0, rh: 0, w: 0 }, sky = { rain: false, cloud: 0.1, rainVis: 0 };
    if (r.kind === 'situ') {
      const el = Math.min(r.el, r.plan.span);
      a = r.plan.anomaly(el, clock.min);
      sky = r.plan.sky(el);
    }
    const v = WS.clampToMonth(clock.month, { t: b.t + a.t + S.noise.t, rh: b.rh + a.rh + S.noise.rh, w: b.w + a.w + S.noise.w });
    return { v, sky, base: b, anom: a };
  }
  /* 상황 전환 시 값이 튀지 않도록: 현재 값과 새 목표의 차이를 잠시 유지했다가 줄임 */
  function retarget() {
    const g = weatherTarget().v;
    S.carry = { t: S.w.temp - g.t, rh: S.w.rh - g.rh, w: S.w.wind - g.w };
  }
  function weatherTick(dt, dSim) {
    const windy = S.run.kind === 'situ' && !!S.run.plan.meta.windyNoise;
    S.noise = WS.stepNoise(S.noise, dSim, WS.season(clock.month), windy, rnd);
    const g = weatherTarget();
    const k = Math.exp(-dt / 0.8);
    S.carry.t *= k; S.carry.rh *= k; S.carry.w *= k;
    S.w.temp = g.v.t + S.carry.t;
    S.w.rh = clamp(g.v.rh + S.carry.rh, 0, 100);
    S.w.wind = Math.max(0, g.v.w + S.carry.w);
    S.w.rain = g.sky.rain;
    S.base = g.base; S.anom = g.anom;
    S.vis.cloud = approach(S.vis.cloud, g.sky.cloud, dt * 0.35);
    S.vis.rainVis = approach(S.vis.rainVis, g.sky.rainVis, dt * (g.sky.rainVis > S.vis.rainVis ? 0.6 : 0.9));
  }

  function startSituation(id, opts) {
    opts = opts || {};
    if (!WS.SITU_META[id]) return false;
    if (!WS.situationAvailable(id, clock.month)) {
      S.captionHold = -1;
      setCaption('cap.na', { situ: t('situ.' + id) }, 3);
      return false;
    }
    if (!opts.fromStory) { S.play = 'manual'; S.story = null; }
    S.paused = false;
    const plan = WS.planSituation(id, clock.month, clock.min, rnd, zParam);
    S.run = { kind: 'situ', id, t: 0, dur: 0, plan, el: 0, idx: 0, done: false };
    S.flow = { reachedAt: null, decidedAt: null, target: null };
    S.captionHold = -1; S.captionNext = null;
    retarget();
    return true;
  }

  function setDim(on, fromStory) {
    setRamp('dim', on ? 1 : 0, 7);
    S.lightFocusUntil = S.time + 9;
    S.lightDir = on ? 'dark' : 'bright';
    if (!fromStory && S.run.kind === 'idle') S.captionHold = -1;
    setCaption(on ? 'cap.dark.1' : 'cap.bright.1');
  }

  /* 자동 재생: 고른 달에 실제로 있었던 상황을 이어서 보여 주고, 같은 출발 시각에서 반복 */
  function startAuto() {
    S.play = 'auto'; S.paused = false;
    S.story = { idx: 0, items: WS.storyFor(clock.month), startMin: clock.min };
    launchStory();
  }
  function launchStory() {
    const it = S.story.items[S.story.idx];
    if (it.kind === 'situ') startSituation(it.id, { fromStory: true });
    else if (it.kind === 'light') { S.run = Object.assign(idleRun(), { kind: 'light', id: 'dark', dur: it.duration }); retarget(); setDim(true, true); }
    else { S.run = Object.assign(idleRun(), { kind: 'end', dur: it.duration }); S.captionHold = -1; setCaption('cap.end'); }
  }
  function advanceStory() {
    S.story.idx++;
    if (S.story.idx >= S.story.items.length) {
      S.story.idx = 0;
      setRamp('dim', 0, 1.6);
      S.lightFocusUntil = -1;
      clock.min = S.story.startMin; saveClock();
    }
    launchStory();
  }

  function resetAll() {
    S.play = 'manual'; S.story = null; S.paused = false;
    S.run = idleRun();
    S.flow = { reachedAt: null, decidedAt: null, target: null };
    S.lightFocusUntil = -1; S.captionHold = -1; S.captionNext = null;
    retarget();
    setRamp('dim', 0, 1.8);
    S.ctrl.light = false; S.pend = {};
    setCaption('cap.idle');
  }

  /* 월·시각 변경: 직접 진행 중인 상황은 새 월·시각(새 출발점)에서 다시 시작하고,
     그 밖에는 새 월·시각의 평년 날씨로 옮겨 갑니다. 캐노피는 규칙대로 반응합니다. */
  function setClock(month, min) {
    clock.month = wrapMonth(month);
    clock.min = wrapMin(min);
    saveClock();
    S.noise = { t: 0, rh: 0, w: 0 };
    const prevId = S.run.kind === 'situ' && S.play === 'manual' ? S.run.id : null;
    if (prevId && WS.situationAvailable(prevId, clock.month)) { startSituation(prevId); return; }
    S.play = 'manual'; S.story = null;
    S.run = idleRun();
    S.flow = { reachedAt: null, decidedAt: null, target: null };
    retarget();
    S.captionHold = -1; S.captionNext = null;
    if (prevId) setCaption('cap.na', { situ: t('situ.' + prevId) });
    else setCaption('cap.clock');
  }
  function toggleFlow() { clock.flow = !clock.flow; saveClock(); }

  /* 모의 시간: 상황 재생 중에는 상황 속도로, 그 밖에는 시간 흐름이 켜졌을 때 화면 1초 = 1분 */
  let clockSavedAt = 0;
  function clockTick(dt) {
    const r = S.run;
    let dSim = 0;
    if (r.kind === 'situ' && !r.done) { dSim = dt * r.plan.rate; r.el += dSim; }
    else if (clock.flow) dSim = dt * WS.CLOCK_RATE / 60;
    if (dSim > 0) {
      clock.min = wrapMin(clock.min + dSim);
      if (S.time - clockSavedAt > 5) { saveClock(); clockSavedAt = S.time; }
    }
    return dSim;
  }

  function runTick(dt) {
    const r = S.run;
    if (r.kind === 'idle') return;
    if (r.kind === 'situ') {
      const caps = r.plan.caps;
      while (r.idx < caps.length && caps[r.idx].at <= r.el) { const c = caps[r.idx++]; setCaption(c.key, c.vars); }
      if (!r.done && r.el >= r.plan.span) {
        r.done = true;   // 하루형은 그 패턴을 유지, 사건형은 평년 날씨로 돌아감
        if (S.play === 'auto' && S.story) { advanceStory(); return; }
        if (r.plan.type === 'event') { S.run = idleRun(); retarget(); }
      }
      return;
    }
    r.t += dt;
    if (S.play === 'auto' && S.story && r.t >= r.dur) advanceStory();
  }

  /* 자막·패널에 쓰는 상황 정보 */
  function situVars(plan) {
    return Object.assign({
      situ: t('situ.' + plan.id),
      src: plan.pattern.scope === 'month' ? t('month.' + plan.month) : plan.pattern.scope === 'season' ? t('season.' + plan.pattern.season) : t('situ.allSeasons'),
      thr: cfg.windFold
    }, plan.capVars);
  }

  /* ---------- 파생값 ---------- */
  function derive(dt) {
    const v = S.vis;
    v.wet = clamp(v.wet + (v.rainVis > 0.15 ? dt / 3 : -dt / 14));
    // 해 높이 → 밤 연출(해발 2° → -8°에서 어두워짐) · 조도(맑은 하늘 × 구름)
    const elev = WS.sunElevation(clock.month, clock.min);
    v.night = clamp((2 - elev) / 10);
    const dimEff = Math.max(v.dim, v.night);
    v.heat = clamp((S.w.temp - 25) / 8) * (1 - v.cloud) * (1 - v.night);   // 아지랑이 연출 (기온 25 → 33°C)
    v.shadow = (1 - 0.95 * v.cloud) * (1 - dimEff) * (0.55 + 0.45 * v.heat);
    S.w.lux = WS.clearSkyLux(clock.month, clock.min) * (1 - 0.85 * v.cloud);
    S.w.luxNow = Math.min(S.w.lux, Math.exp(Math.log(Math.max(1, S.w.lux)) * (1 - v.dim) + Math.log(12) * v.dim));
  }
  const curW = () => ({ rain: S.w.rain, wind: S.w.wind, lux: S.w.luxNow, hour: clock.min / 60, temp: S.w.temp, rh: S.w.rh });

  /* ---------- 제어 ---------- */
  function controlTick() {
    const d = WS.decide(curW(), S.ctrl, cfg);
    S.live = d;
    S.ctrl.windActive = d.windActive;
    stage('canopy', d.canopy, d.canopyReason);
    stage('light', d.light, d.lightReason);
  }

  /* 기준 도달 → (지연) → 제어 판단 → 애니메이션 */
  function stage(key, val, reason) {
    const cur = S.ctrl[key];
    const p = S.pend[key];
    if (val === cur) { if (p) delete S.pend[key]; S.ctrl[key + 'Reason'] = reason; return; }
    if (!p || p.val !== val) {
      S.pend[key] = { val, reason, at: S.time + cfg.decisionDelay };
      onReached(key, val, reason);
    } else if (S.time >= p.at) {
      S.ctrl[key] = val; S.ctrl[key + 'Reason'] = reason;
      delete S.pend[key];
      onDecided(key, val, reason);
    }
  }
  function onReached(key, val, reason) {
    if (key === 'canopy') {
      S.flow = { reachedAt: S.time, decidedAt: null, target: val };
      setCaption('evt.' + val + '.' + reason, null, 4.2);
    } else if (key === 'light') {
      setCaption(val ? 'evt.light.on' : 'evt.light.off', null, 3.5);
    }
  }
  function onDecided(key) {
    if (key === 'canopy' && S.flow.reachedAt != null) S.flow.decidedAt = S.time;
  }

  /* ---------- 구동부(화면) ---------- */
  function actuate(dt) {
    const target = S.ctrl.canopy === 'deploy' ? 1 : 0;
    S.canopyP = approach(S.canopyP, target, dt / cfg.canopyDuration);
    S.lightLevel = approach(S.lightLevel, S.ctrl.light ? 1 : 0, dt / 0.6);
  }

  /* ---------- 보행자 ---------- */
  const PX_PER_M = 100;
  function personTick(dt) {
    const P = S.person;
    const ext = WS.easeCanopy(S.canopyP);
    const raining = S.vis.rainVis > 0.2;
    const covered = ext > 0.6 && P.x > WS.GEO.coverX[0] && P.x < WS.GEO.coverX[1];
    const wants = raining;

    let move = 0;
    if (wants) {
      if (P.spot == null) P.spot = clamp(P.x, 705, 835) + (P.x < 770 ? 8 : -8);
      const d = P.spot - P.x;
      if (Math.abs(d) > 2) {
        const sp = (raining && !covered ? 1.7 : 1.3) * PX_PER_M;
        move = Math.sign(d) * Math.min(Math.abs(d), sp * dt);
        P.dir = Math.sign(d);
      }
    } else {
      P.spot = null;
      move = P.dir * 1.25 * PX_PER_M * dt;
      if (P.x + move > 1170) P.dir = -1;
      if (P.x + move < 70) P.dir = 1;
    }
    P.x += move;
    P.moving = Math.abs(move) > 0.01;
    if (P.moving) P.phase += Math.abs(move) / 30;
    else P.phase = 0;
    P.pose = raining && !covered ? 'shield' : 'normal';
  }

  /* ---------- 메인 루프 ---------- */
  let scene;
  let last = performance.now();
  // 터치 기기(휴대폰·태블릿)는 30fps로 그려 발열·메모리 부담을 줄임
  const lowPower = params.get('fps') === '30' || (params.get('fps') !== '60' && window.matchMedia && matchMedia('(pointer: coarse)').matches);
  WS.LOW_POWER = lowPower;
  function frame(now) {
    requestAnimationFrame(frame);
    if (lowPower && now - last < 30) return;
    try { step(now); window.__renders = (window.__renders || 0) + 1; } catch (err) { console.error('[weather-sim] frame error', err); }
  }
  function step(now) {
    let dt = Math.min(0.05, (now - last) / 1000) * timeScale;
    last = now;
    if (!S.paused) {
      S.time += dt;
      const dSim = clockTick(dt);
      runTick(dt);
      updateRamps();
      weatherTick(dt, dSim);
      derive(dt);
      controlTick();
      actuate(dt);
      personTick(dt);
      captionTick();
    } else dt = 0;
    scene.render({
      cloud: S.vis.cloud, rainVis: S.vis.rainVis, wet: S.vis.wet, dim: Math.max(S.vis.dim, S.vis.night), heat: S.vis.heat, shadow: S.vis.shadow,
      wind: S.w.wind, t: S.time, canopyP: S.canopyP, lightLevel: S.lightLevel, person: S.person
    }, dt);
    updateUI();
  }

  /* ============================================================
   * 화면 갱신
   * ============================================================ */
  const txt = (el, s) => { if (el && el._t !== s) { el.textContent = s; el._t = s; } };
  const cls = (el, c, on) => { if (el && el.classList.contains(c) !== !!on) el.classList.toggle(c, !!on); };
  const css = (el, p, v) => { if (el && el['_' + p] !== v) { el.style[p] = v; el['_' + p] = v; } };

  function focusKey() {
    if (S.time < S.lightFocusUntil) return 'lux';
    if (S.run.kind === 'situ') return WS.SITU_META[S.run.id].focus;
    if (S.run.kind === 'light') return 'lux';
    return 'temp';
  }
  function canopyStateWord() {
    const p = S.canopyP, tgt = S.ctrl.canopy === 'deploy' ? 1 : 0;
    if (p === tgt) return tgt ? t('state.deployed') : t('state.folded');
    return tgt ? t('state.deploying') : t('state.folding');
  }

  function reasonInfo(focus) {
    const w = curW();
    const vars = { wind: fmt.wind(w.wind), lux: fmt.lux(w.lux) };
    const d = S.live || S.ctrl;
    if (focus === 'lux') {
      const lr = S.live ? S.live.lightReason : S.ctrl.lightReason;
      if (lr === 'dark') return { main: t('reason.light.on', { lux: vars.lux, thr: cfg.lightOn }), sub: t('reason.light.on.sub') };
      if (lr === 'bright') return { main: t('reason.light.off', { lux: vars.lux, thr: cfg.lightOff }), sub: t('reason.light.off.sub') };
      return { main: t('reason.light.hold', { lux: vars.lux }), sub: t('reason.light.hold.sub', { state: S.ctrl.light ? t('state.on') : t('state.off') }) };
    }
    const r = d.canopyReason;
    switch (r) {
      case 'wind': return { main: t('reason.wind'), sub: t(w.rain ? 'reason.wind.subRain' : 'reason.wind.sub', { wind: vars.wind, thr: cfg.windFold }), tone: 'wind' };
      case 'rain': return { main: t('reason.rain'), sub: t('reason.rain.sub'), tone: 'rain' };
      default: return { main: t('reason.clear'), sub: t('reason.clear.sub') };
    }
  }

  function keyMetric(focus) {
    const w = curW(), C = WS.CLIMATE[clock.month], R = C.range, month = monthName();
    const m = { label: t('metric.' + focus), unit: '', value: '', fill: 0, marks: [], status: '', statusTone: '', thr: '' };
    if (focus === 'rain') {
      m.value = w.rain ? t('val.rainYes') : t('val.rainNo');
      m.fill = w.rain ? 1 : S.vis.rainVis * 0.5;
      m.status = w.rain ? t('status.rainDetected') : t('status.noRain');
      m.statusTone = w.rain ? 'rain' : '';
      m.thr = t('thr.kmaRain', { month, p: (C.rainShare * 100).toFixed(1) });
    } else if (focus === 'temp' || focus === 'rh') {
      // 막대 = 그 달 관측 최저~최고, 눈금 = 그 시각 하위·상위 5%, 상태 = 평년(그 시각 중앙값) 대비
      const isT = focus === 'temp';
      const q = isT ? S.base.stats.t : S.base.stats.rh;
      const lo = isT ? R.t[0] : R.rh[0], hi = isT ? R.t[1] : R.rh[1];
      const pos = v => clamp((v - lo) / Math.max(1e-6, hi - lo));
      const f = isT ? fmt.temp : fmt.rh, unit = isT ? '°C' : '%';
      const val = isT ? w.temp : w.rh, dev = val - q[1];
      m.value = f(val); m.unit = unit; m.fill = pos(val);
      m.marks = [{ at: pos(q[0]), label: t('mark.p5', { v: f(q[0]) }) }, { at: pos(q[2]), label: t('mark.p95', { v: f(q[2]) }) }];
      m.status = t('status.dev', { d: fmt.signed(dev, isT ? 1 : 0), unit });
      if (isT) m.statusTone = dev >= 2 ? 'heat' : dev <= -2 ? 'cold' : '';
      else m.statusTone = dev <= -10 ? 'hold' : dev >= 10 ? 'rain' : '';
      m.thr = t('thr.kmaRange', { month, lo: f(lo), hi: f(hi), unit });
    } else if (focus === 'wind') {
      const hi = Math.max(cfg.windFold * 1.6, R.w[1]);
      m.value = fmt.wind(w.wind); m.unit = 'm/s'; m.fill = clamp(w.wind / hi);
      m.marks = [{ at: cfg.windFold / hi, label: t('mark.wind', { v: cfg.windFold }) }];
      const active = (S.live ? S.live.windActive : S.ctrl.windActive);
      if (active) { m.status = t('status.windReached'); m.statusTone = 'wind'; }
      else { m.status = t('status.windBelow'); m.statusTone = ''; }
      m.thr = t('thr.kmaWind', { month, max: fmt.wind(R.w[1]), p50: fmt.wind(S.base.w) });
    } else {
      const pos = v => clamp((Math.log10(Math.max(1, v)) - 1) / 4);
      m.value = fmt.lux(w.lux); m.unit = 'lx'; m.fill = pos(w.lux);
      m.marks = [{ at: pos(cfg.lightOn), label: t('mark.lightOn', { v: cfg.lightOn }) }, { at: pos(cfg.lightOff), label: t('mark.lightOff', { v: cfg.lightOff }) }];
      if (w.lux <= cfg.lightOn) { m.status = t('status.luxDark'); m.statusTone = 'light'; }
      else if (w.lux >= cfg.lightOff) { m.status = t('status.luxBright'); }
      else { m.status = t('status.between'); m.statusTone = 'hold'; }
      m.thr = t('thr.lux');
    }
    return m;
  }

  const UI = {};
  function cacheUI() {
    ['pSceneName', 'pSceneSub', 'kLabel', 'kValue', 'kUnit', 'kFill', 'kMark1', 'kMark2', 'kStatus', 'kThr', 'kCard',
      'rMain', 'rSub', 'rCard', 'f1', 'f2', 'f3', 'f3label',
      'mRain', 'mTemp', 'mRh', 'mDev', 'mWind', 'mLux', 'cRain', 'cTemp', 'cRh', 'cDev', 'cWind', 'cLux',
      'ckMonth', 'ckSeason', 'ckTime', 'btnFlow', 'ckBox',
      'dCanopy', 'dCanopyIcon', 'dLight', 'badgePlay', 'sceneChip', 'lightChip', 'captionText', 'caption',
      'pauseVeil', 'btnPause', 'btnManual', 'btnAuto', 'controls', 'panel'].forEach(id => { UI[id] = $(id); });
    UI.sbtns = [...document.querySelectorAll('.sbtn')];
  }

  function updateUI() {
    const focus = focusKey();

    /* 장면 이름 */
    let sceneName;
    if (S.run.kind === 'situ') sceneName = t('situ.' + S.run.id) + (S.run.done ? t('situ.holding') : '');
    else if (S.run.kind === 'light') sceneName = t('scene.dark');
    else if (S.run.kind === 'end') sceneName = t('scene.end');
    else sceneName = t('scene.idle');
    txt(UI.pSceneName, sceneName);
    txt(UI.sceneChip, sceneName);
    const lightNote = S.time < S.lightFocusUntil ? t(S.lightDir === 'dark' ? 'chip.dark' : 'chip.bright') : (S.vis.dim > 0.5 ? t('chip.dark') : '');
    let sub = lightNote;
    if (!sub && S.run.kind === 'situ') sub = t(S.run.plan.type === 'event' ? 'situ.src.event' : 'situ.src.day', Object.assign({ month: monthName() }, situVars(S.run.plan)));
    else if (!sub) sub = t('situ.src.idle');
    txt(UI.pSceneSub, sub);
    txt(UI.lightChip, lightNote);
    cls(UI.lightChip, 'show', !!lightNote);

    /* 핵심 수치 */
    const m = keyMetric(focus);
    txt(UI.kLabel, m.label);
    txt(UI.kValue, m.value);
    txt(UI.kUnit, m.unit);
    css(UI.kFill, 'width', (m.fill * 100).toFixed(1) + '%');
    // 두 눈금이 가까우면 이름표를 바깥쪽으로 벌려 겹치지 않게 함
    const close = m.marks.length === 2 && Math.abs(m.marks[0].at - m.marks[1].at) < 0.15;
    [UI.kMark1, UI.kMark2].forEach((el, i) => {
      const mk = m.marks[i];
      css(el, 'display', mk ? 'block' : 'none');
      cls(el, 'lbl-l', close && i === 0); cls(el, 'lbl-r', close && i === 1);
      if (mk) { css(el, 'left', (mk.at * 100).toFixed(1) + '%'); txt(el.firstElementChild, mk.label); }
    });
    txt(UI.kStatus, m.status);
    UI.kStatus.dataset.tone = m.statusTone;
    UI.kCard.dataset.tone = m.statusTone;
    txt(UI.kThr, m.thr);

    /* 작동 이유 */
    const r = reasonInfo(focus);
    txt(UI.rMain, r.main);
    txt(UI.rSub, r.sub);
    UI.rCard.dataset.tone = r.tone || '';
    const lightFocus = focus === 'lux';
    txt(UI.f3label, lightFocus ? t('flow.light') : t('flow.canopy'));
    const f = S.flow;
    let s1 = 'off', s2 = 'off', s3 = 'off';
    if (lightFocus) {
      const pendL = S.pend.light;
      s1 = (pendL || S.ctrl.light) ? 'done' : 'off';
      s2 = S.ctrl.light ? 'done' : pendL ? 'active' : 'off';
      s3 = S.ctrl.light ? (S.lightLevel >= 1 ? 'done' : 'active') : 'off';
    } else if (f.reachedAt != null) {
      s1 = 'done';
      s2 = f.decidedAt != null ? 'done' : 'active';
      const tgt = f.target === 'deploy' ? 1 : 0;
      s3 = f.decidedAt == null ? 'off' : (S.canopyP === tgt ? 'done' : 'active');
    }
    UI.f1.dataset.s = s1; UI.f2.dataset.s = s2; UI.f3.dataset.s = s3;

    /* 보조 수치 */
    const w = curW();
    txt(UI.mRain, w.rain ? t('val.rainYes') : t('val.rainNo'));
    txt(UI.mTemp, fmt.temp(w.temp) + '°C');
    txt(UI.mRh, fmt.rh(w.rh) + '%');
    txt(UI.mDev, fmt.signed(w.temp - S.base.t, 1) + '°C');
    txt(UI.mWind, fmt.wind(w.wind) + ' m/s');
    txt(UI.mLux, fmt.lux(w.lux) + ' lx');
    cls(UI.cRain, 'focus', focus === 'rain'); cls(UI.cTemp, 'focus', focus === 'temp'); cls(UI.cRh, 'focus', focus === 'rh');
    cls(UI.cWind, 'focus', focus === 'wind'); cls(UI.cLux, 'focus', focus === 'lux');

    /* 모의 시각 */
    txt(UI.ckMonth, monthName());
    txt(UI.ckSeason, seasonName());
    UI.ckBox.dataset.season = WS.season(clock.month);
    txt(UI.ckTime, WS.fmtClock(clock.min));
    cls(UI.btnFlow, 'on', clock.flow);
    txt(UI.btnFlow, clock.flow ? t('clock.flowOn') : t('clock.flowOff'));

    /* 캐노피 · 조명 */
    txt(UI.dCanopy, canopyStateWord());
    UI.dCanopyIcon.dataset.s = S.ctrl.canopy;
    txt(UI.dLight, S.ctrl.light ? t('state.on') : t('state.off'));
    txt(UI.badgePlay, S.play === 'auto' ? t('play.auto') : t('play.manual'));

    /* 자막 */
    const capVars = Object.assign({ month: monthName(), season: seasonName(), time: WS.fmtClock(clock.min) },
      S.run.kind === 'situ' ? situVars(S.run.plan) : {}, S.caption.vars || {});
    txt(UI.captionText, t(S.caption.key, capVars));

    /* 버튼 상태 */
    UI.sbtns.forEach(b => {
      const id = b.dataset.situ, on = S.run.kind === 'situ' && S.run.id === id;
      const n = WS.situationCount(id, clock.month);
      cls(b, 'active', on);
      cls(b, 'na', n === 0);
      txt(b.querySelector('small'), n === 0 ? t('sb.none') : t(WS.SITU_META[id].type === 'event' ? 'sb.events' : 'sb.days', { n }));
      const bar = b.querySelector('.prog');
      css(bar, 'width', on ? (clamp(S.run.el / S.run.plan.span) * 100).toFixed(1) + '%' : '0%');
    });
    cls(UI.btnManual, 'on', S.play === 'manual'); cls(UI.btnAuto, 'on', S.play === 'auto');
    txt(UI.btnPause.querySelector('span'), S.paused ? t('btn.resume') : t('btn.pause'));
    css(UI.pauseVeil, 'display', S.paused ? 'flex' : 'none');
  }

  /* ============================================================
   * 고정 문구 · 설정 · 작동 원리
   * ============================================================ */
  function applyStaticI18n() {
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
    document.title = t('app.docTitle');
    txt($('btnLang'), lang === 'ko' ? 'EN' : '한국어');
  }

  /* '작동 원리': 값을 만드는 방법 · 캐노피 규칙 · 자료 · 고른 달의 상황 사례 */
  function buildPrinciple() {
    const box = (title, sub, cls2) => `<div class="fbox ${cls2 || ''}"><b>${title}</b><span>${sub || ''}</span></div>`;
    const arrow = label => `<div class="farrow"><span>${label || ''}</span></div>`;
    const meta = WS.CLIMATE_META, C = WS.CLIMATE[clock.month], month = monthName();
    const make = [
      box(t('pr.base'), t('pr.base.sub')), arrow('+'),
      box(t('pr.anom'), t('pr.anom.sub'), 'sim'), arrow('+'),
      box(t('pr.noise'), t('pr.noise.sub')), arrow(),
      box(t('pr.clamp'), t('pr.clamp.sub')), arrow(),
      box(t('pr.out'), t('pr.out.sub'), 'done')
    ].join('');
    const rules = [
      box(t('pr.ruleIn'), t('pr.ruleIn.sub')), arrow(),
      box(t('pr.ruleWind'), t('pr.ruleWind.sub', { fold: cfg.windFold, rel: cfg.windRelease })), arrow(t('pr.else')),
      box(t('pr.ruleRain'), t('pr.ruleRain.sub')), arrow(t('pr.else')),
      box(t('pr.ruleClear'), t('pr.ruleClear.sub')),
      box(t('pr.ruleLight'), t('pr.ruleLight.sub', { on: cfg.lightOn, off: cfg.lightOff }), 'side')
    ].join('');
    const scopeName = p => p.scope === 'month' ? month : p.scope === 'season' ? t('season.' + p.season) : t('situ.allSeasons');
    const rows = WS.SITUATIONS.map(id => {
      const n = WS.situationCount(id, clock.month), pat = WS.situationPattern(id, clock.month);
      const unit = t(WS.SITU_META[id].type === 'event' ? 'pr.unitEvent' : 'pr.unitDay');
      return `<tr class="${n ? '' : 'na'}"><td>${t('situ.' + id)}</td><td>${t('pr.rule.' + id)}</td><td>${n ? n + unit : t('sb.none')}</td><td>${n ? t('pr.from', { src: scopeName(pat), n: pat.n, unit }) : '—'}</td></tr>`;
    }).join('');
    $('principleBody').innerHTML = `
      <div class="lane"><div class="lane-title"><b>${t('pr.makeTitle')}</b><span>${t('pr.makeSub')}</span></div><div class="flow">${make}</div></div>
      <div class="lane alt"><div class="lane-title"><b>${t('pr.ruleTitle')}</b><span>${t('pr.ruleSub')}</span></div><div class="flow">${rules}</div></div>
      <div class="pr-bottom">
        <div class="pr-ver"><h4>${t('pr.dataTitle')}</h4><ul>
          <li><i>${t('pr.dataSrc')}</i>${t('pr.dataSrcV')}</li>
          <li><i>${t('pr.dataPeriod')}</i>${t('pr.dataPeriodV', { a: meta.period[0], b: meta.period[1], n: meta.minutes.toLocaleString('en-US') })}</li>
          <li><i>${month}</i>${t('pr.dataMonthV', { years: C.years.join(', '), days: C.days })}</li>
          <li><i>${t('pr.dataSnow')}</i>${t('pr.dataSnowV')}</li>
        </ul></div>
        <div class="pr-table"><h4>${t('pr.tableTitle', { month })}</h4>
          <table><thead><tr><th>${t('pr.colSitu')}</th><th>${t('pr.colRule')}</th><th>${t('pr.colN')}</th><th>${t('pr.colPattern')}</th></tr></thead><tbody>${rows}</tbody></table>
          <p class="pr-foot">${t('pr.tableFoot')}</p></div>
      </div>`;
  }

  function buildSettings() {
    const f = WS.CONFIG_FIELDS.map(fd => `
      <label class="sf"><span class="sf-l">${t('cfg.' + fd.key)}${fd.key.startsWith('decision') || fd.key.startsWith('canopy') ? '' : ` <em>${t('thr.exampleShort')}</em>`}</span>
      <span class="sf-i"><input type="number" id="cfg_${fd.key}" step="${fd.step}" min="${fd.min}" max="${fd.max}" value="${cfg[fd.key]}"><i>${fd.unit}</i></span>
      <span class="sf-h">${t('cfgh.' + fd.key)}</span></label>`).join('');
    $('settingsBody').innerHTML = `
      <section><h3>${t('set.thresholds')}</h3><p class="warnline">${t('set.windWarn')}</p><div class="sgrid">${f}</div></section>
      <section class="srow">
        <div><h3>${t('set.lang')}</h3>
          <label class="radio"><input type="radio" name="lang" value="ko" ${lang === 'ko' ? 'checked' : ''}> 한국어</label>
          <label class="radio"><input type="radio" name="lang" value="en" ${lang === 'en' ? 'checked' : ''}> English</label>
        </div>
        <div><h3>${t('set.keys')}</h3><p class="keys">${t('set.keysList')}</p></div>
      </section>
      <p class="serr" id="settingsErr"></p>`;
  }

  function saveSettings() {
    const next = Object.assign({}, cfg);
    WS.CONFIG_FIELDS.forEach(fd => { next[fd.key] = parseFloat($('cfg_' + fd.key).value); });
    const errs = WS.validateConfig(next);
    if (errs.length) { $('settingsErr').textContent = errs.map(e => t(e.split(':')[0], { f: t('cfg.' + (e.split(':')[1] || '')) })).join(' · '); return; }
    cfg = next; LS.set('config', Object.assign({ _v: WS.CONFIG_VERSION }, cfg));
    const newLang = document.querySelector('input[name=lang]:checked').value;
    if (newLang !== lang) { lang = newLang; LS.set('lang', lang); applyStaticI18n(); }
    closeOverlay('settings');
  }

  function openOverlay(id) {
    if (id === 'settings') buildSettings();
    if (id === 'principle') buildPrinciple();
    $(id).hidden = false;
  }
  function closeOverlay(id) { $(id).hidden = true; }

  /* ---------- 화면 맞춤 (16:9, 스크롤 없음) ---------- */
  function fit() {
    const s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    const st = $('stage');
    st.style.transform = `translate(-50%, -50%) scale(${s})`;
    scene && scene.fx.resize((window.devicePixelRatio || 1) * s);
  }

  /* ---------- 입력 ---------- */
  function bind() {
    UI.sbtns.forEach(b => b.addEventListener('click', () => startSituation(b.dataset.situ)));
    $('btnDark').onclick = () => setDim(true);
    $('btnBright').onclick = () => setDim(false);
    $('btnManual').onclick = () => { S.play = 'manual'; S.story = null; };
    $('btnAuto').onclick = () => startAuto();
    $('btnReset').onclick = () => resetAll();
    $('btnPause').onclick = () => { S.paused = !S.paused; };
    $('btnFull').onclick = () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen && document.documentElement.requestFullscreen().catch(() => {});
      else document.exitFullscreen && document.exitFullscreen();
    };
    $('btnPrinciple').onclick = () => openOverlay('principle');
    $('btnPrincipleBack').onclick = () => closeOverlay('principle');
    $('btnSettings').onclick = () => openOverlay('settings');
    $('btnSettingsClose').onclick = () => closeOverlay('settings');
    $('btnSettingsSave').onclick = saveSettings;
    $('btnSettingsDefault').onclick = () => { WS.CONFIG_FIELDS.forEach(fd => { $('cfg_' + fd.key).value = WS.DEFAULT_CONFIG[fd.key]; }); };
    $('btnLang').onclick = () => { lang = lang === 'ko' ? 'en' : 'ko'; LS.set('lang', lang); applyStaticI18n(); if (!$('settings').hidden) buildSettings(); if (!$('principle').hidden) buildPrinciple(); };
    $('btnMonPrev').onclick = () => setClock(clock.month - 1, clock.min);
    $('btnMonNext').onclick = () => setClock(clock.month + 1, clock.min);
    $('btnHourPrev').onclick = () => setClock(clock.month, Math.ceil(clock.min / 60) * 60 - 60);
    $('btnHourNext').onclick = () => setClock(clock.month, Math.floor(clock.min / 60) * 60 + 60);
    $('btnFlow').onclick = () => toggleFlow();

    window.addEventListener('keydown', e => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') { closeOverlay('principle'); closeOverlay('settings'); return; }
      if (k >= '1' && k <= String(WS.SITUATIONS.length) && k.length === 1) startSituation(WS.SITUATIONS[+k - 1]);
      else if (k === 'd') setDim(true);
      else if (k === 'b') setDim(false);
      else if (k === ' ') { e.preventDefault(); S.paused = !S.paused; }
      else if (k === 'a') startAuto();
      else if (k === 'h') resetAll();
      else if (k === 'm') setClock(clock.month + (e.shiftKey ? -1 : 1), clock.min);
      else if (k === 't') setClock(clock.month, e.shiftKey ? Math.ceil(clock.min / 60) * 60 - 60 : Math.floor(clock.min / 60) * 60 + 60);
      else if (k === 'c') toggleFlow();
      else if (k === 'f') $('btnFull').click();
      else if (k === 'p') { const p = $('principle'); p.hidden ? openOverlay('principle') : closeOverlay('principle'); }
    });
    window.addEventListener('resize', fit);
  }

  /* ---------- 시작 ---------- */
  function boot() {
    cacheUI();
    scene = new WS.Scene($('world'), $('lights'), $('fx'));
    applyStaticI18n();
    bind();
    fit();
    if (params.get('auto') === '1') startAuto();
    requestAnimationFrame(t0 => { last = t0; requestAnimationFrame(frame); });

    // 테스트·디버그용 (브라우저 콘솔에서 상태 확인)
    window.__weatherSim = { S, get cfg() { return cfg; }, startSituation, setDim, startAuto, resetAll, setClock, toggleFlow };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
