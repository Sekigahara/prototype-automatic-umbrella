#!/usr/bin/env python3
"""
KMA AWS 관측값 → 월·시각별 기후 통계 + 날씨 상황 패턴 → js/climate-kma.js
=======================================================================
저장소의 원자료(dataset/SURFACE_AWS_*_MI_*.csv, 1분 자료)에서 두 가지를 계산합니다.

1) 기후 통계 (WS.CLIMATE): 월(1~12)·시각(0~23시)별 기온·습도·풍속 분위수와 강수 비율,
   월별 관측 최저·최고. 앱은 고른 월·시각의 중앙값에서 출발합니다 (lookup).

2) 날씨 상황 패턴 (WS.SITUATION_DATA): 실제 관측 사례에서 뽑은 '평년(같은 월·시각 중앙값)
   대비 차이(편차)'의 시간 변화. 앱은 lookup 값에 이 편차를 더해 상황을 재현합니다.
   - 사건형 (비, 호우): 강수 감지 구간(15분 이하 끊김은 이어 봄)을 시작 시각에 맞춰 겹쳐
     시작 전 30분 · 내리는 동안(길이를 0~1로 정규화) · 그친 뒤 60분의 편차 분위수(p25/p50/p75),
     지속 시간 분위수, 계절별 사례 수를 저장. 비: 10분 이상·5 mm 미만, 호우: 5 mm 이상.
   - 하루형 (폭염, 열대야, 영하, 건조, 강풍): 조건을 만족한 날의 시각별(0~23시) 편차 분위수.
     폭염 일 최고 ≥ 33 °C(기상청 폭염 기준 기온), 열대야 일 최저 ≥ 25 °C, 영하 일 최저 < 0 °C,
     건조 일 최저 습도 ≤ 25 %, 강풍 하루 1분 풍속 p95 ≥ 4 m/s.
   - 같은 달 사례가 충분하면(사건형 8건, 하루형 2일 이상) 그 달 패턴을, 아니면 계절
     (봄 3~5, 여름 6~8, 가을 9~11, 겨울 12~2월, 5개 이상) 패턴을, 그래도 부족하면 전체 사례
     패턴을 씁니다 (편차는 각 달의 중앙값 기준이라, 같은 '폭염'도 6월과 8월의 편차가 다름).
     월별 사례 수로 그 달에 고를 수 있는지 정합니다.
   - 눈은 이 지점 자료에 영하권 강수가 사실상 없어(1건) 만들지 않습니다.
   - 짧은 변동(15분 이동평균에서 벗어나는 1분 변동)의 크기도 계절별로 저장합니다.

원자료가 바뀌었을 때만 다시 실행하면 됩니다 (pandas 필요, conda env "weather_env"):
    python tools/build_climate.py                 # 저장소 루트의 dataset/ 사용
    python tools/build_climate.py --source <폴더>
"""
import argparse
import json
import sys
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

APP = Path(__file__).resolve().parents[1]
REPO = APP.parents[1]
OUT = APP / "js" / "climate-kma.js"
VARS = {"t": "temperature", "rh": "humidity", "w": "wind_speed"}
SEASONS = {12: "winter", 1: "winter", 2: "winter", 3: "spring", 4: "spring", 5: "spring",
           6: "summer", 7: "summer", 8: "summer", 9: "autumn", 10: "autumn", 11: "autumn"}
Q = [0.25, 0.5, 0.75]
MONTH_MIN = {"event": 8, "day": 2}   # 월별 패턴을 저장하는 최소 사례 수


def load(source: Path) -> pd.DataFrame:
    sys.path.insert(0, str(REPO))
    from modules.dataset.dataset import load_aws  # 저장소의 KMA 로더 (cp949, 한글 열 이름 처리)

    df = load_aws(source).set_index("timestamp")
    df = df[["temperature", "humidity", "wind_speed", "rain", "rain_flag"]]
    df = df[~df.index.duplicated(keep="first")].sort_index()
    return df.asfreq("1min")  # 결측 분은 NaN 으로 둠 (사건 추출 때 결측 구간 제외)


def r1(x):
    return None if x is None or not np.isfinite(x) else round(float(x), 1)


def r2(x):
    return None if x is None or not np.isfinite(x) else round(float(x), 2)


# ---------------------------------------------------------------- 기후 통계 --

def build_climate(df: pd.DataFrame) -> dict:
    d = df.dropna(subset=list(VARS.values())).copy()
    d["rain_flag"] = d["rain_flag"].fillna(0.0)
    d["month"], d["hour"] = d.index.month, d.index.hour
    months = {}
    for m, x in d.groupby("month"):
        hours = []
        for h in range(24):
            y = x[x["hour"] == h]
            hours.append({
                "t": [r1(v) for v in y["temperature"].quantile([0.05, 0.5, 0.95])],   # 기온 p5 · p50 · p95 (°C)
                "rh": [r1(v) for v in y["humidity"].quantile([0.05, 0.5, 0.95])],     # 상대습도 p5 · p50 · p95 (%)
                "w": [r1(v) for v in y["wind_speed"].quantile([0.5, 0.95])],          # 풍속 p50 · p95 (m/s)
                "rainP": round(float((y["rain_flag"] > 0).mean()), 3),                # 강수 감지 비율
            })
        months[int(m)] = {
            "years": sorted(int(v) for v in set(x.index.year)),
            "days": int(x.index.normalize().nunique()),
            "minutes": int(len(x)),
            "range": {  # 월 전체 관측 범위 (모의값은 이 안에서만 움직임)
                "t": [r1(x["temperature"].min()), r1(x["temperature"].max())],
                "rh": [r1(x["humidity"].min()), r1(x["humidity"].max())],
                "w": [0.0, r1(x["wind_speed"].max())],
            },
            "rainShare": round(float((x["rain_flag"] > 0).mean()), 3),
            "hours": hours,
        }
    return months


def anomalies(df: pd.DataFrame, climate: dict) -> pd.DataFrame:
    """각 1분 값 - 같은 달·같은 시각(분 단위 보간)의 중앙값."""
    out = pd.DataFrame(index=df.index)
    month = df.index.month.to_numpy()
    hour = (df.index.hour + df.index.minute / 60).to_numpy()
    for k, col in VARS.items():
        med = np.full(len(df), np.nan)
        for m, c in climate.items():
            sel = month == m
            i = 0 if k == "w" else 1  # w 는 [p50, p95], t·rh 는 [p5, p50, p95]
            p50 = np.array([hh[k][i] for hh in c["hours"]] + [c["hours"][0][k][i]], dtype=float)  # 24시 = 0시
            med[sel] = np.interp(hour[sel], np.arange(25), p50)
        out[k] = df[col].to_numpy() - med
    return out


# ------------------------------------------------------------- 사건형 상황 --

PRE, POST, NU = 30, 60, 21                       # 시작 전 30분, 그친 뒤 60분, 내리는 동안 21점
PRE_PTS = np.arange(-PRE, 1, 5)                  # -30, -25, ... 0 분
POST_PTS = np.arange(0, POST + 1, 5)             # 0, 5, ... 60 분


def precip_events(df: pd.DataFrame) -> list:
    wet = df["rain_flag"].fillna(0) > 0
    starts = df.index[wet & ~wet.shift(1, fill_value=False)]
    ends = df.index[wet & ~wet.shift(-1, fill_value=False)]
    merged = []
    for s, e in zip(starts, ends):
        if merged and s - merged[-1][1] <= pd.Timedelta(minutes=15):
            merged[-1][1] = e
        else:
            merged.append([s, e])
    return merged


def event_records(df, an, events):
    recs = []
    smooth = an.rolling(5, center=True, min_periods=3).mean()   # 1분 잡음 완화 (5분 이동평균)
    for s, e in events:
        lo, hi = s - pd.Timedelta(minutes=PRE), e + pd.Timedelta(minutes=POST)
        win = df.loc[lo:hi]
        if len(win) != int((hi - lo).total_seconds() // 60) + 1 or win[list(VARS.values())].isna().any().any():
            continue  # 앞뒤 구간까지 결측 없는 사건만
        dur = int((e - s).total_seconds() // 60) + 1
        a = smooth.loc[lo:hi]
        rel = ((a.index - s).total_seconds() / 60).to_numpy()
        during = a.loc[s:e]
        u = np.linspace(0, 1, len(during)) if len(during) > 1 else np.array([0.0])
        rec = {"start": s, "dur": dur, "mm": float(df.loc[s:e, "rain"].fillna(0).sum()),
               "wet": float((df.loc[s:e, "rain_flag"].fillna(0) > 0).mean())}
        for k in VARS:
            rec["pre_" + k] = np.interp(PRE_PTS, rel[rel <= 0], a[k].to_numpy()[rel <= 0])
            rec["dur_" + k] = np.interp(np.linspace(0, 1, NU), u, during[k].to_numpy())
            post_rel = ((a.loc[e:].index - e).total_seconds() / 60).to_numpy()
            rec["post_" + k] = np.interp(POST_PTS, post_rel, a.loc[e:, k].to_numpy())
        recs.append(rec)
    return recs


def summarize_events(recs: list) -> dict:
    if not recs:
        return None
    out = {"n": len(recs),
           "len": [int(round(v)) for v in np.quantile([r["dur"] for r in recs], Q)],  # 지속 시간 p25/p50/p75 (분)
           "mmPerMin": r2(np.median([r["mm"] / r["dur"] for r in recs])),
           "wet": r2(np.median([r["wet"] for r in recs]))}
    for ph in ("pre", "dur", "post"):
        out[ph] = {k: [[r1(v) for v in np.quantile(np.stack([r[f"{ph}_{k}"] for r in recs]), q, axis=0)] for q in Q]
                   for k in VARS}
    return out


# ------------------------------------------------------------- 하루형 상황 --

DAY_RULES = {
    "heatwave": ("일 최고기온 ≥ 33 °C", lambda d: d["tmax"] >= 33),
    "tropical": ("일 최저기온 ≥ 25 °C", lambda d: d["tmin"] >= 25),
    "freezing": ("일 최저기온 < 0 °C", lambda d: d["tmin"] < 0),
    "dry":      ("일 최저 상대습도 ≤ 25 %", lambda d: d["rhmin"] <= 25),
    "windy":    ("하루 1분 풍속 p95 ≥ 4 m/s", lambda d: d["wp95"] >= 4),
}


def day_table(df):
    d = df.dropna(subset=list(VARS.values()))
    g = d.groupby(d.index.normalize())
    days = pd.DataFrame({"n": g.size(), "tmax": g["temperature"].max(), "tmin": g["temperature"].min(),
                         "rhmin": g["humidity"].min(), "wp95": g["wind_speed"].quantile(0.95)})
    return days[days["n"] >= 1200]  # 하루 20시간 이상 자료가 있는 날만


def day_profiles(an, day_index):
    """조건 날들의 시각별 평균 편차 → 분위수 (p25/p50/p75) × 24시간."""
    if len(day_index) == 0:
        return None
    sel = an[an.index.normalize().isin(day_index)]
    hourly = sel.groupby([sel.index.normalize(), sel.index.hour]).mean()
    out = {"n": int(len(day_index))}
    for k in VARS:
        tab = hourly[k].unstack().reindex(columns=range(24)).interpolate(axis=1, limit_direction="both")
        out[k] = [[r1(v) for v in tab.quantile(q, axis=0).to_numpy()] for q in Q]
    return out


# ------------------------------------------------------------------ 변동 크기 --

def noise_sd(df, mask=None):
    d = df if mask is None else df[mask]
    res = {}
    for k, col in VARS.items():
        s = df[col]
        dev = (s - s.rolling(15, center=True, min_periods=10).mean())
        if mask is not None:
            dev = dev[mask]
        res[k] = r2(dev.std())
    return res


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    ap.add_argument("--source", type=Path, default=REPO / "dataset")
    a = ap.parse_args()
    df = load(a.source)
    climate = build_climate(df)
    an = anomalies(df, climate)
    season_of = lambda ts: SEASONS[ts.month]

    # 사건형
    recs = event_records(df, an, precip_events(df))
    kinds = {"rain": [r for r in recs if r["dur"] >= 10 and r["mm"] < 5],
             "heavy": [r for r in recs if r["mm"] >= 5]}
    situ = {}
    for kind, rs in kinds.items():
        situ[kind] = {"type": "event",
                      "rule": "강수 10분 이상 · 합계 5 mm 미만" if kind == "rain" else "강수 합계 5 mm 이상",
                      "all": summarize_events(rs),
                      "season": {s: summarize_events([r for r in rs if season_of(r["start"]) == s])
                                 for s in ("spring", "summer", "autumn", "winter")},
                      "month": {m: summarize_events(sub) for m in range(1, 13)
                                if len(sub := [r for r in rs if r["start"].month == m]) >= MONTH_MIN["event"]},
                      "months": {m: sum(1 for r in rs if r["start"].month == m) for m in range(1, 13)}}

    # 하루형
    days = day_table(df)
    for kind, (rule, f) in DAY_RULES.items():
        idx = days.index[f(days)]
        situ[kind] = {"type": "day", "rule": rule,
                      "all": day_profiles(an, idx),
                      "season": {s: day_profiles(an, idx[[SEASONS[t.month] == s for t in idx]])
                                 for s in ("spring", "summer", "autumn", "winter")},
                      "month": {m: day_profiles(an, idx[idx.month == m]) for m in range(1, 13)
                                if int((idx.month == m).sum()) >= MONTH_MIN["day"]},
                      "months": {m: int(sum(1 for t in idx if t.month == m)) for m in range(1, 13)}}

    # 짧은 변동 크기 (계절별, 강풍 날의 바람은 따로)
    season_arr = np.array([SEASONS[m] for m in df.index.month])
    noise = {s: noise_sd(df, season_arr == s) for s in ("spring", "summer", "autumn", "winter")}
    windy_mask = df.index.normalize().isin(days.index[DAY_RULES["windy"][1](days)])
    noise["windyWind"] = noise_sd(df, windy_mask)["w"]

    src_ids = sorted({p.name.split('_')[2] for p in a.source.glob('*.csv')})
    valid = df.dropna(subset=list(VARS.values()))
    meta = {
        "source": "KMA AWS 1분 자료 (" + ", ".join(src_ids) + "번 지점)",
        "period": [str(valid.index.min().date()), str(valid.index.max().date())],
        "minutes": int(len(valid)),
        "built": str(date.today()),
        "anomaly": "편차 = 관측값 - 같은 달·같은 시각(분 단위 보간) 중앙값",
        "noSnow": "영하권(≤ 1 °C) 강수 사례 1건 — 눈 상황은 만들지 않음",
    }
    js = ("/* 자동 생성 파일 — 직접 고치지 마세요. tools/build_climate.py 로 다시 만듭니다.\n"
          " * KMA AWS 관측값의 월·시각별 통계(WS.CLIMATE)와 날씨 상황 패턴(WS.SITUATION_DATA). */\n"
          "window.WS = window.WS || {};\n"
          f"WS.CLIMATE_META = {json.dumps(meta, ensure_ascii=False)};\n"
          f"WS.CLIMATE = {json.dumps(climate, ensure_ascii=False, separators=(',', ':'))};\n"
          f"WS.SITUATION_DATA = {json.dumps(situ, ensure_ascii=False, separators=(',', ':'))};\n"
          f"WS.NOISE_SD = {json.dumps(noise, separators=(',', ':'))};\n")
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write(js)

    print(f"{OUT} ({OUT.stat().st_size // 1024} KB), {meta['period'][0]} ~ {meta['period'][1]}, {meta['minutes']:,} min")
    for kind, s in situ.items():
        by = {k: (v["n"] if v else 0) for k, v in s["season"].items()}
        months = {m: n for m, n in s["months"].items() if n}
        line = f"{kind:9s} n={s['all']['n'] if s['all'] else 0:4d} seasons={by} months={months}"
        if s["type"] == "event" and s["all"]:
            A = s["all"]
            line += (f"\n          len p25/50/75={A['len']} min | during dT p50 mid={A['dur']['t'][1][NU // 2]}"
                     f" dRH={A['dur']['rh'][1][NU // 2]} dW={A['dur']['w'][1][NU // 2]} | pre dRH@-30={A['pre']['rh'][1][0]}"
                     f" post dT@60={A['post']['t'][1][-1]}")
        elif s["all"]:
            A = s["all"]
            line += f"\n          14h dT={A['t'][1][14]} dRH={A['rh'][1][14]} dW={A['w'][1][14]} | 04h dT={A['t'][1][4]}"
        print(line)
    print("noise sd:", noise)


if __name__ == "__main__":
    main()
