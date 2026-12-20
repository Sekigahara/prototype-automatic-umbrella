/* ============================================================
 * 날씨 시뮬레이터 — 기본 설정
 * ------------------------------------------------------------
 * 아래 기준값은 모두 "시연용 예시값"입니다.
 * 실제 캐노피의 구조·안전 한계가 아닙니다.
 *   - 캐노피는 비와 강풍에만 반응합니다 (더위 기준 없음).
 *   - 강풍: KMA 1분 평균 풍속 기준. 관측 상위 1% ≈ 4.8 m/s, 상위 0.1% ≈ 6.3 m/s
 *           (10 m/s 같은 값은 이 관측 자료에 거의 나오지 않음)
 * 앱의 [설정] 화면에서 바꾸면 브라우저에 저장됩니다.
 * ============================================================ */
window.WS = window.WS || {};

WS.CONFIG_VERSION = 3;  // 저장된 설정의 형식 (형식이 다른 이전 저장값은 버림)

WS.DEFAULT_CONFIG = {
  windFold: 4.5,      // 강풍 기준 (m/s)     — 이 값 이상이면 비가 와도 캐노피 접힘 (최우선)
  windRelease: 3,     // 강풍 해제 기준 (m/s) — 강풍 판정 후 이 값 이하로 내려가야 해제
  lightOn: 50,        // 조명 켜짐 기준 (lx) — 이 값 이하면 캐노피 아래 조명 켜짐
  lightOff: 150,      // 조명 꺼짐 기준 (lx) — 이 값 이상이면 조명 꺼짐
  decisionDelay: 0.9, // 기준 도달 → 제어 판단 표시까지의 시간 (초)
  canopyDuration: 4.5 // 화면 속 캐노피 펼침/접힘 애니메이션 시간 (초)
};

/* 설정 화면에 표시할 항목 정의 */
WS.CONFIG_FIELDS = [
  { key: 'windFold',    unit: 'm/s', step: 0.5, min: 1,  max: 20 },
  { key: 'windRelease', unit: 'm/s', step: 0.5, min: 0,  max: 20 },
  { key: 'lightOn',     unit: 'lx',  step: 5,   min: 1,  max: 5000 },
  { key: 'lightOff',    unit: 'lx',  step: 5,   min: 1,  max: 10000 },
  { key: 'decisionDelay', unit: 's', step: 0.1, min: 0,  max: 5 },
  { key: 'canopyDuration', unit: 's', step: 0.5, min: 1, max: 20 }
];

WS.validateConfig = function (c) {
  const errs = [];
  for (const f of WS.CONFIG_FIELDS) {
    const v = c[f.key];
    if (typeof v !== 'number' || !isFinite(v)) errs.push('err.number:' + f.key);
    else if (v < f.min || v > f.max) errs.push('err.range:' + f.key);
  }
  if (!(c.windRelease < c.windFold)) errs.push('err.wind');
  if (!(c.lightOn < c.lightOff)) errs.push('err.light');
  return errs;
};
