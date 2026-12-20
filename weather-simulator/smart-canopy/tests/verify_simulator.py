#!/usr/bin/env python3
"""
날씨 시뮬레이터 자동 확인 (Playwright + Chrome/Chromium 필요)
    pip install playwright
    python tests/verify_simulator.py [--chrome "C:/Program Files/Google/Chrome/Application/chrome.exe"]
결과: tests/out/ 에 스크린샷과 report.json
  1) 비 상황: 구름 → 강우 감지 → 기준 도달 → 판단 → 캐노피 펼침 순서와 속도, 보행자 이동
  2) 강풍 우선 규칙: 비가 와도 강풍 기준 이상이면 접힘, 해제 기준까지 유지 (WS.decide 직접 확인 —
     바람은 KMA 사례 패턴에서 나오므로 장면으로 강풍을 '만들지' 않음)
  3) 그 달의 모든 날씨 상황 동작 · 관측 범위 유지 · 사례 없는 상황은 거부 · 조명 · 자동 재생
     (외부 네트워크 차단 상태, 콘솔 오류 없음)
"""
import argparse, json, os, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'tests', 'out'); os.makedirs(OUT, exist_ok=True)
FILE_URL = 'file://' + os.path.join(ROOT, 'index.html')
# 결과가 월·시각(KMA 통계)과 사례 차이(난수)에 따라 달라지므로 7월 14시 · 중앙값 패턴(z=0)으로 고정
CLOCK = 'month=7&hour=14&flow=0&seed=1&z=0'
SNAP = """() => { const S = window.__weatherSim.S; return {
  t: S.time, el: S.run.el, run: S.run.kind + ':' + S.run.id, rain: S.w.rain, rainVis: S.vis.rainVis, cloud: S.vis.cloud,
  temp: S.w.temp, rh: S.w.rh, month: S.clock.month, min: S.clock.min, wind: S.w.wind, lux: S.w.luxNow, canopy: S.ctrl.canopy, reason: S.ctrl.canopyReason, pend: S.pend.canopy ? S.pend.canopy.val : null,
  range: WS.CLIMATE[S.clock.month].range, p: S.canopyP, light: S.ctrl.light, px: S.person.x, pose: S.person.pose, flow: S.flow, cap: S.caption.key,
  panel: document.getElementById('panel').innerText, top: document.getElementById('topbar').innerText } }"""
FORBIDDEN = ['Jetson', 'Shelly', '블라인드', '연동', 'undefined', 'NaN']

report = {}
def ok(name, cond, detail):
    report[name] = {'pass': bool(cond), 'detail': detail}
    print(('PASS ' if cond else 'FAIL ') + name + ' — ' + json.dumps(detail, ensure_ascii=False))

def new_page(b):
    pg = b.new_page(viewport={'width': 1920, 'height': 1080})
    errs = []
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.route('**/*', lambda r: r.abort() if r.request.url.startswith('http') else r.continue_())
    return pg, errs

def sample(pg, seconds, every=0.2, shots=None):
    rows, t0 = [], time.time(); shots = dict(shots or {})
    while time.time() - t0 < seconds:
        rows.append(pg.evaluate(SNAP)); el = time.time() - t0
        for k in list(shots):
            if el >= k: pg.screenshot(path=os.path.join(OUT, shots.pop(k)))
        time.sleep(every)
    return rows

def first(rows, f):
    for r in rows:
        if f(r): return r
    return None

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--chrome', default='/usr/bin/google-chrome'); a = ap.parse_args()
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=a.chrome if os.path.exists(a.chrome) else None)

        # ---------- 1) 비 상황 (실시간, 7월 비 사례 중앙값: 시작 전 20분 + 34분 비 + 30분, 약 24초) ----------
        pg, errs = new_page(b)
        pg.goto(FILE_URL + '?' + CLOCK); time.sleep(1.2)
        pg.screenshot(path=os.path.join(OUT, '00_start.png'))
        pg.keyboard.press('1')
        rows = sample(pg, 14, shots={3.0: '01_rain_clouds.png', 6.6: '02_rain_detected.png', 9.0: '03_canopy_deploying.png', 13.0: '04_sheltered.png'})
        t0 = rows[0]['t']
        clouds = first(rows, lambda r: r['cloud'] > 0.5)
        flag = first(rows, lambda r: r['rain'])
        drops = first(rows, lambda r: r['rainVis'] > 0.05)
        reached = first(rows, lambda r: r['pend'] == 'deploy')
        decided = first(rows, lambda r: r['canopy'] == 'deploy')
        full = first(rows, lambda r: r['p'] >= 1 and r['canopy'] == 'deploy')
        end = rows[-1]
        times = {k: (round(v['t'] - t0, 2) if v else None) for k, v in dict(clouds=clouds, rainFlag=flag, drops=drops, thresholdReached=reached, decided=decided, canopyFull=full).items()}
        seq_ok = all(v is not None for v in times.values()) and times['clouds'] < times['rainFlag'] <= times['thresholdReached'] < times['decided'] < times['canopyFull'] and times['drops'] < times['decided']
        pace_ok = seq_ok and (times['canopyFull'] - times['rainFlag']) >= 4 and (times['decided'] - times['thresholdReached']) >= 0.5
        covered = end['rain'] and 560 < end['px'] < 980 and end['pose'] == 'normal'
        in_range = all(r['range']['t'][0] - 0.05 <= r['temp'] <= r['range']['t'][1] + 0.05 and r['range']['rh'][0] - 0.05 <= r['rh'] <= r['range']['rh'][1] + 0.05 for r in rows)
        ok('1_rain_situation', seq_ok and pace_ok and covered and in_range and end['reason'] == 'rain', {
            'times_s': times, 'rain_to_full_s': round(times['canopyFull'] - times['rainFlag'], 2) if seq_ok else None,
            'sim_clock_start_end': [round(rows[0]['min']), round(end['min'])], 'values_in_kma_range': in_range,
            'person_x_start': round(rows[0]['px']), 'person_x_end': round(end['px']), 'person_pose_end': end['pose'], 'reason': end['reason']})

        # ---------- 2) 강풍 우선 규칙 ----------
        seq = pg.evaluate("""() => { const c = WS.DEFAULT_CONFIG, out = []; let prev = null;
          for (const w of [2.0, 4.6, 3.5, 2.9]) { prev = WS.decide({ rain: true, wind: w, lux: 1000 }, prev, c); out.push([w, prev.canopy, prev.canopyReason]); }
          return out; }""")
        want = [[2.0, 'deploy', 'rain'], [4.6, 'fold', 'wind'], [3.5, 'fold', 'wind'], [2.9, 'deploy', 'rain']]
        ok('2_wind_priority_rule', seq == want, {'rain_true_wind_sequence': seq})
        pg.close()

        # ---------- 3) 전체 날씨 상황 (7월: 비·호우·폭염·열대야·강풍 있음, 영하·건조 없음) ----------
        pg, errs = new_page(b)
        pg.goto(FILE_URL + '?speed=4&' + CLOCK); time.sleep(1)
        seen_bad, results = [], {}
        ids = pg.evaluate('() => WS.SITUATIONS')
        for i, name in enumerate(ids):
            pg.evaluate('() => window.__weatherSim.resetAll()'); pg.evaluate('() => window.__weatherSim.setClock(7, 840)'); time.sleep(0.3)
            avail = pg.evaluate(f"() => WS.situationAvailable('{name}', 7)")
            pg.keyboard.press(str(i + 1))
            rows = sample(pg, 6.5 if avail else 1.0, every=0.25)
            for r in rows:
                for f in FORBIDDEN:
                    if f in r['panel'] or f in r['top']: seen_bad.append(f)
            rng = rows[-1]['range']
            results[name] = {'available': avail, 'started': any(r['run'] == 'situ:' + name for r in rows),
                             'reasons': sorted({r['reason'] for r in rows}), 'rain_seen': any(r['rain'] for r in rows),
                             'in_range': all(rng['t'][0] - 0.05 <= r['temp'] <= rng['t'][1] + 0.05 and rng['rh'][0] - 0.05 <= r['rh'] <= rng['rh'][1] + 0.05 and 0 <= r['wind'] <= rng['w'][1] + 0.05 for r in rows),
                             'na_caption': any(r['cap'] == 'cap.na' for r in rows)}
        pg.evaluate('() => window.__weatherSim.resetAll()'); pg.evaluate('() => window.__weatherSim.setClock(7, 840)'); time.sleep(0.5)   # 낮으로 되돌린 뒤 조명 연출
        pg.keyboard.press('d'); rows = sample(pg, 3.5, every=0.25); results['dark'] = {'light': rows[-1]['light'], 'lux': round(rows[-1]['lux'])}
        pg.keyboard.press('b'); rows = sample(pg, 3.5, every=0.25); results['bright'] = {'light': rows[-1]['light'], 'lux': round(rows[-1]['lux'])}
        pg.keyboard.press('a'); rows = sample(pg, 30, every=0.5)
        story = [r['run'] for r in rows]; story_seq = [s for i, s in enumerate(story) if i == 0 or story[i - 1] != s]
        for r in rows:
            for f in FORBIDDEN:
                if f in r['panel'] or f in r['top']: seen_bad.append(f)
        last = rows[-1]
        situ_ok = all(v['started'] == v['available'] and v['in_range'] for k, v in results.items() if k in ids)
        situ_ok = situ_ok and not results['freezing']['available'] and results['freezing']['na_caption']
        situ_ok = situ_ok and 'rain' in results['rain']['reasons'] and 'rain' in results['heavy']['reasons']
        situ_ok = situ_ok and all(set(v['reasons']) <= {'rain', 'wind', 'clear'} for k, v in results.items() if k in ids)   # 캐노피는 비·강풍에만 반응
        situ_ok = situ_ok and results['dark']['light'] and not results['bright']['light']
        story_ok = story_seq[:2] == ['situ:heatwave', 'situ:rain']
        badge_ok = '날씨 시뮬레이터' in last['top'] and '모의 기상값' in last['top']
        pg.screenshot(path=os.path.join(OUT, '07_auto_play.png'))
        ok('3_all_situations', situ_ok and story_ok and badge_ok and not seen_bad and not errs, {
            'situations': results, 'auto_story_order': story_seq, 'forbidden_text_seen': sorted(set(seen_bad)), 'console_errors': errs[:5], 'badges_ok': badge_ok})
        pg.close()

        b.close()

    json.dump(report, open(os.path.join(OUT, 'report.json'), 'w'), ensure_ascii=False, indent=2)
    print('\n', sum(v['pass'] for v in report.values()), '/', len(report), 'passed')

if __name__ == '__main__':
    main()
