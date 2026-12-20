/* ============================================================
 * 날씨 상황 — KMA 관측 사례에서 뽑은 패턴으로 시간 변화를 재현
 * ------------------------------------------------------------
 * 출발점은 lookup: 고른 월·시각의 평년값(중앙값, js/climate.js WS.baseline).
 * 상황을 고르면 그 시각부터 모의 시간이 흐르며, 평년값에 '실제 사례의 편차'를 더합니다.
 *   값 = 평년(월·시각) + 상황 편차(진행 시점) + 짧은 변동  → 그 달 관측 범위로 제한
 *
 * 편차 패턴은 tools/build_climate.py 가 KMA 1분 자료에서 계산합니다 (WS.SITUATION_DATA).
 *   사건형  비 · 호우  : 실제 강수 사례들을 시작 시각에 맞춰 겹친 편차
 *                        (시작 전 30분 · 내리는 동안(길이 정규화) · 그친 뒤 60분)
 *   하루형  폭염 · 열대야 · 영하 · 건조 · 강풍 : 조건을 만족한 날들의 시각별(0~23시) 편차
 *   · 같은 달 사례가 충분하면(사건형 8건 · 하루형 2일 이상) 그 달 패턴, 아니면 계절 패턴(5개 이상),
 *     그래도 부족하면 전체 사례 패턴을 씁니다. 편차는 각 달 중앙값 기준이라 같은 '폭염'도
 *     6월(평년보다 +6°C)과 8월(폭염이 평년인 달, +0.8°C)의 모양이 다릅니다.
 *   · 사례 사이의 차이(p25~p75)는 실행할 때마다 난수로 골라 매번 조금씩 다르게 재현합니다
 *     (URL ?seed=숫자 로 고정, ?z=0 이면 늘 중앙값 패턴).
 *   · 그 달에 사례가 없는 상황은 고를 수 없습니다. 눈은 이 지점 자료에 영하권 강수가
 *     사실상 없어(1건) 만들지 않습니다.
 *
 * 화면 재생 속도: 사건 전체(또는 하루형 6시간)를 약 24초에 보여 주도록 모의 시간을 빠르게 돌립니다.
 * ============================================================ */
window.WS = window.WS || {};

(function () {
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, u) => a + (b - a) * u;
  const VARS = ['t', 'rh', 'w'];
  const MIN_N = 5;              // 계절 패턴을 쓰기 위한 최소 사례 수
  const PRE = 20, POST = 30;    // 화면에서 보여 줄 시작 전 / 그친 뒤 구간 (분). 자료는 30 / 60분까지 있음
  const DAY_SPAN = 360;         // 하루형 상황을 재생하는 모의 시간 (분)
  const REAL_SEC = 24;          // 상황 하나를 화면에서 보여 주는 시간 (초, 대략)

  /* 버튼 순서 = 키 1~7 */
  WS.SITUATIONS = ['rain', 'heavy', 'heatwave', 'tropical', 'freezing', 'dry', 'windy'];

  /* 화면 연출: 집중해서 보여 줄 수치 · 구름 */
  WS.SITU_META = {
    rain:     { focus: 'rain', type: 'event', rainVis: 0.7 },
    heavy:    { focus: 'rain', type: 'event', rainVis: 1.0, realSec: 28 },
    heatwave: { focus: 'temp', type: 'day', cloud: 0.04 },
    tropical: { focus: 'temp', type: 'day', cloud: 0.15 },
    freezing: { focus: 'temp', type: 'day', cloud: 0.08 },
    dry:      { focus: 'rh',   type: 'day', cloud: 0.0 },
    windy:    { focus: 'wind', type: 'day', cloud: 0.35, windyNoise: true }
  };

  WS.situationCount = (id, month) => (WS.SITUATION_DATA[id].months[month] || 0);
  WS.situationAvailable = (id, month) => WS.situationCount(id, month) > 0;

  /* 그 달 패턴 → 계절 패턴 → 전체 사례 패턴 (사례가 충분한 쪽) */
  WS.situationPattern = function (id, month) {
    const D = WS.SITUATION_DATA[id], s = WS.season(month);
    const M = D.month && D.month[month], P = D.season[s];
    if (M) return { p: M, scope: 'month', season: s, n: M.n };
    if (P && P.n >= MIN_N) return { p: P, scope: 'season', season: s, n: P.n };
    return { p: D.all, scope: 'all', season: null, n: D.all.n };
  };

  /* 분위수 3줄([p25[], p50[], p75[]])에서 위치 x(소수 색인)·z(-1~1) 값 */
  function sampleQ(q3, x, z) {
    const L = q3[1].length - 1;
    x = clamp(x, 0, L);
    const i = Math.floor(x), j = Math.min(L, i + 1), u = x - i;
    const at = row => lerp(row[i], row[j], u);
    const m = at(q3[1]);
    return z >= 0 ? m + z * (at(q3[2]) - m) : m + z * (m - at(q3[0]));
  }
  /* 하루형: 0~23시 순환 보간 */
  function sampleHour(q3, min, z) {
    const h = (((min / 60) % 24) + 24) % 24;
    const i = Math.floor(h), j = (i + 1) % 24, u = h - i;
    const at = row => lerp(row[i], row[j], u);
    const m = at(q3[1]);
    return z >= 0 ? m + z * (at(q3[2]) - m) : m + z * (m - at(q3[0]));
  }
  const sgn = (v, d) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d);
  const fromQ3 = (q, z) => z >= 0 ? q[1] + z * (q[2] - q[1]) : q[1] + z * (q[1] - q[0]);

  /* 상황 계획: 출발 월·시각과 난수로 이번 재현의 모양을 정함
     z: 사례 사이 차이에서 어디쯤을 쓸지 (변수별, -1=p25 · 0=p50 · +1=p75) */
  WS.planSituation = function (id, month, startMin, rnd, zFixed) {
    const meta = WS.SITU_META[id];
    const pat = WS.situationPattern(id, month);
    const tri = () => zFixed != null ? zFixed : (rnd() + rnd() - 1);   // 가운데가 잦은 삼각분포
    const z = { t: tri(), rh: tri(), w: tri(), len: tri() };
    const plan = { id, type: meta.type, meta, month, startMin, pattern: pat, z };

    if (meta.type === 'event') {
      const P = pat.p;
      const len = Math.max(10, Math.round(fromQ3(P.len, z.len)));
      plan.len = len;
      plan.span = PRE + len + POST;
      plan.rate = plan.span / (meta.realSec || REAL_SEC);       // 모의 분 / 화면 초
      plan.anomaly = el => {                                      // el: 상황 시작 후 모의 분
        const rel = el - PRE;
        const a = {};
        for (const k of VARS) {
          if (rel < 0) a[k] = sampleQ(P.pre[k], (rel + 30) / 5, z[k]);
          else if (rel <= len) a[k] = sampleQ(P.dur[k], rel / len * (P.dur[k][1].length - 1), z[k]);
          else a[k] = sampleQ(P.post[k], (rel - len) / 5, z[k]);
        }
        return a;
      };
      plan.sky = el => {
        const rel = el - PRE;
        if (rel < 0) return { rain: false, cloud: lerp(0.15, 0.85, (rel + PRE) / PRE), rainVis: 0 };
        if (rel <= len) return { rain: true, cloud: id === 'heavy' ? 0.97 : 0.9, rainVis: meta.rainVis };
        return { rain: false, cloud: lerp(0.9, 0.3, clamp((rel - len) / POST, 0, 1)), rainVis: 0 };
      };
      const mid = plan.anomaly(PRE + len / 2);
      plan.caps = [
        { at: 0, key: 'cap.' + id + '.pre' },
        { at: PRE, key: 'cap.' + id + '.on' },
        { at: PRE + len * 0.45, key: 'cap.' + id + '.mid', vars: { drh: sgn(mid.rh, 0), dt: sgn(mid.t, 1) } },
        { at: PRE + len, key: 'cap.' + id + '.end' }
      ];
      plan.capVars = { len, med: P.len[1], lo: P.len[0], hi: P.len[2], hours: (len / 60).toFixed(1) };
    } else {
      const P = pat.p;
      plan.span = DAY_SPAN;
      plan.rate = DAY_SPAN / REAL_SEC;
      plan.anomaly = (el, clockMin) => {
        const a = {};
        for (const k of VARS) a[k] = sampleHour(P[k], clockMin, z[k]);
        return a;
      };
      plan.sky = () => ({ rain: false, cloud: meta.cloud, rainVis: 0 });
      // 이 상황이 가장 뚜렷한 시각(편차 최대/최소)을 자막에 알려 줌
      const key = id === 'dry' ? 'rh' : id === 'windy' ? 'w' : 't';
      const sign = id === 'freezing' || id === 'dry' ? -1 : 1;
      let best = 0;
      for (let h = 0; h < 24; h++) if (sign * P[key][1][h] > sign * P[key][1][best]) best = h;
      const peak = P[key][1][best];
      plan.caps = [
        { at: 0, key: 'cap.day.start' },
        { at: DAY_SPAN * 0.35, key: 'cap.' + id + '.mid' },
        { at: DAY_SPAN, key: 'cap.day.hold' }
      ];
      plan.capVars = { peakH: String(best).padStart(2, '0') + ':00', peak: sgn(peak, 1) };
    }
    plan.capVars.n = pat.n;
    plan.capVars.days = WS.situationCount(id, month);
    return plan;
  };

  /* 자동 재생: 그 달에 실제로 있었던 상황만, 최대 4개 + 어두워짐 */
  const STORY_ORDER = ['heatwave', 'freezing', 'rain', 'dry', 'windy', 'tropical', 'heavy'];
  WS.storyFor = function (month) {
    const ids = STORY_ORDER.filter(id => WS.situationAvailable(id, month)).slice(0, 4);
    return ids.map(id => ({ kind: 'situ', id }))
      .concat([{ kind: 'light', dim: true, duration: 8 }, { kind: 'end', duration: 3 }]);
  };
})();
