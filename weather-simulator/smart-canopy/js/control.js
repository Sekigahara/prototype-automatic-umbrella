/* ============================================================
 * 캐노피 반응 규칙
 * ------------------------------------------------------------
 * 시뮬레이터의 캐노피는 비와 강풍에만 반응합니다.
 *
 * 입력 w: { rain, wind, lux }
 * 우선순위
 *   1) 강풍 기준 이상  → 캐노피 접힘 (비가 와도)
 *   2) 강우 있음       → 캐노피 펼침
 *   3) 그 밖           → 캐노피 접힘
 *   조명: 조도 ≤ 켜짐 기준 → 켜짐 / 조도 ≥ 꺼짐 기준 → 꺼짐 / 사이 → 유지
 * ============================================================ */
window.WS = window.WS || {};

WS.decide = function (w, prev, cfg) {
  prev = prev || { canopy: 'fold', light: false, windActive: false };

  // 강풍: 기준 이상에서 판정, 해제 기준 이하로 내려가야 해제 (경계값 근처 반복 동작 방지)
  const windActive = prev.windActive ? (w.wind > cfg.windRelease) : (w.wind >= cfg.windFold);

  let canopy, canopyReason;
  if (windActive)  { canopy = 'fold';   canopyReason = 'wind'; }
  else if (w.rain) { canopy = 'deploy'; canopyReason = 'rain'; }
  else             { canopy = 'fold';   canopyReason = 'clear'; }

  let light, lightReason;
  if (w.lux <= cfg.lightOn)       { light = true;  lightReason = 'dark'; }
  else if (w.lux >= cfg.lightOff) { light = false; lightReason = 'bright'; }
  else                            { light = !!prev.light; lightReason = 'hold'; }

  return { canopy, canopyReason, windActive, light, lightReason };
};
