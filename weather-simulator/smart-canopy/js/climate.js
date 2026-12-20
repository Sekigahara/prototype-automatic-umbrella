/* ============================================================
 * 월·시각 → 평년(기준) 날씨 (KMA 관측 통계 기반)
 * ------------------------------------------------------------
 * js/climate-kma.js (tools/build_climate.py 가 만드는 자동 생성 파일)의
 * 월(1~12)·시각(0~23시)별 분위수를 읽습니다.
 *
 *   평년(기준) : 그 달·그 시각의 중앙값 (p50, 정시 사이는 선형 보간)
 *                → 날씨 상황(js/situations.js)은 이 값에서 출발해 '편차'를 더합니다.
 *   짧은 변동  : 15분 이동평균에서 벗어나는 1분 변동의 표준편차(계절별)를
 *                시간 상관(약 5분)을 가진 잡음으로 더합니다.
 *   범위 제한  : 모든 값은 그 달의 실제 관측 최저~최고 안으로 제한됩니다.
 *
 * 체감온도(UTCI 등)는 계산하지 않습니다 — 기온·습도·풍속·강우만 만듭니다.
 * 조도는 KMA 자료에 없어(일사 결측) 해 높이(위도 37.5°N, 경도 127°E, KST)로 계산합니다.
 * ============================================================ */
window.WS = window.WS || {};

(function () {
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, u) => a + (b - a) * u;
  const MID_DOY = [15, 46, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349]; // 각 달 15일
  const LAT = 37.5, LON = 127.0, TZ_LON = 135;                            // 한국 중부, KST(UTC+9)
  const rad = d => d * Math.PI / 180;

  WS.CLOCK_RATE = 60;       // 시간 흐름 켜짐: 화면 1초 = 모의 시간 1분
  WS.DEFAULT_CLOCK = { month: 6, min: 14 * 60, flow: false };

  WS.season = m => (m >= 3 && m <= 5) ? 'spring' : (m >= 6 && m <= 8) ? 'summer' : (m >= 9 && m <= 11) ? 'autumn' : 'winter';
  WS.fmtClock = min => {
    const m = ((Math.floor(min) % 1440) + 1440) % 1440;
    return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  };

  /* 그 달·시각의 통계 (정시 사이는 선형 보간) */
  function hourStats(month, min) {
    const H = WS.CLIMATE[month].hours;
    const h = (((min / 60) % 24) + 24) % 24;
    const i = Math.floor(h), j = (i + 1) % 24, u = h - i;
    const a = H[i], b = H[j];
    const mix = (x, y) => Array.isArray(x) ? x.map((v, k) => lerp(v, y[k], u)) : lerp(x, y, u);
    return { t: mix(a.t, b.t), rh: mix(a.rh, b.rh), w: mix(a.w, b.w), rainP: mix(a.rainP, b.rainP) };
  }
  WS.hourStats = hourStats;

  /* 평년(기준) 날씨: 그 달·시각 중앙값 */
  WS.baseline = function (month, min) {
    const s = hourStats(month, min);
    return { t: s.t[1], rh: s.rh[1], w: s.w[0], stats: s };
  };

  /* 그 달 관측 범위 안으로 제한 */
  WS.clampToMonth = function (month, v) {
    const R = WS.CLIMATE[month].range;
    return { t: clamp(v.t, R.t[0], R.t[1]), rh: clamp(v.rh, Math.max(0, R.rh[0]), Math.min(100, R.rh[1])), w: clamp(v.w, 0, R.w[1]) };
  };

  /* 짧은 변동: 시간 상관 잡음 (Ornstein–Uhlenbeck, 모의 시간 기준 τ = 5분)
     sd: 계절별 1분 변동 표준편차. 강풍 날의 바람은 더 크게 흔들립니다. */
  WS.NOISE_TAU_MIN = 5;
  WS.stepNoise = function (n, dSimMin, season, windy, rnd) {
    if (!(dSimMin > 0)) return n;
    const sd = WS.NOISE_SD[season];
    const a = Math.exp(-dSimMin / WS.NOISE_TAU_MIN), b = Math.sqrt(1 - a * a);
    const g = () => { // 표준정규 난수 (Box–Muller)
      const u = Math.max(1e-9, rnd()), v = rnd();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };
    return {
      t: n.t * a + sd.t * b * g(),
      rh: n.rh * a + sd.rh * b * g(),
      w: n.w * a + (windy ? WS.NOISE_SD.windyWind : sd.w) * b * g()
    };
  };

  /* 해 높이 (도) — 각 달 15일 기준 */
  WS.sunElevation = function (month, min) {
    const doy = MID_DOY[month - 1];
    const decl = rad(23.44) * Math.sin(2 * Math.PI * (284 + doy) / 365);
    const B = 2 * Math.PI * (doy - 81) / 364;
    const eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B); // 균시차 (분)
    const solarH = min / 60 + (4 * (LON - TZ_LON) + eot) / 60;
    const ha = rad(15 * (solarH - 12));
    const s = Math.sin(rad(LAT)) * Math.sin(decl) + Math.cos(rad(LAT)) * Math.cos(decl) * Math.cos(ha);
    return Math.asin(clamp(s, -1, 1)) * 180 / Math.PI;
  };

  /* 맑은 하늘 조도 (lx): 낮 ≈ 400 + 120,000·sin(h)^1.15, 시민박명(-6°)까지 400 → 3 lx, 그 뒤 0.5 lx */
  WS.clearSkyLux = function (month, min) {
    const e = WS.sunElevation(month, min);
    if (e >= 0) return 400 + 120000 * Math.pow(Math.sin(rad(e)), 1.15);
    if (e >= -6) return 3 * Math.pow(400 / 3, (e + 6) / 6);
    if (e >= -12) return 0.5 * Math.pow(3 / 0.5, (e + 12) / 6);
    return 0.5;
  };

  /* 재현 가능한 난수 (URL ?seed= 로 고정 가능) */
  WS.makeRng = function (seed) {
    let a = (seed >>> 0) || 1;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
})();
