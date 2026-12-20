# 날씨 시뮬레이터

월(계절)과 시각을 정하고 날씨 상황(비 · 호우 · 폭염 · 열대야 · 영하 · 건조 · 강풍)을 고르면,
**KMA AWS 1분 관측 자료**에서 뽑은 패턴대로 기온 · 습도 · 풍속 · 강우가 변하는 웹 시뮬레이터입니다.
화면 속 거리의 캐노피 쉼터는 비가 오면 펼쳐지고, 바람이 강하면 접힙니다.

- **서버로 실행 (실시간 연결 포함):** 상위 폴더(`weather-simulator/`)에서 환경을 켠 뒤 `python server.py` → http://127.0.0.1:8000 (API 문서: `/docs`)
  - 서버 환경(Python ≥ 3.11, 권장 3.12)은 추론 파이프라인 환경(`weather_env`)과 따로입니다. 처음 한 번, 또는 다시 만들 때:

    ```bash
    ./setup_env.sh venv     # .venv  → source .venv/bin/activate
    ./setup_env.sh conda    # weather_sim (environment.yml) → conda activate weather_sim
    python server.py --host 0.0.0.0 --port 8000    # Linux 서버: 다른 기기에서 접속하려면 0.0.0.0
    ```

    Ubuntu 22.04의 기본 python3은 3.10이라 venv에는 쓸 수 없습니다 → conda를 쓰거나 python3.12를 설치하세요.
- **파일만 열기:** `dist/weather-simulator.html` 더블클릭 (인터넷 · 설치 불필요, 실시간 연결 없음)
- **사용 안내:** [docs/실행안내.md](docs/실행안내.md)

서버로 열면 화면이 `ws://<서버>/ws/simulator`로 모의 기상값을 1분(모의 시간)마다 보내고, 다른 프로그램은
`ws://<서버>/ws/listen`에서 실시간으로 받거나 명령을 보낼 수 있습니다. 메시지 형식은 `../server.py` 머리말을 보세요.

## 값을 만드는 방법

```
값 = 평년(고른 달 · 시각의 KMA 중앙값) + 상황 편차(실제 사례 패턴) + 짧은 변동 → 그 달 관측 범위로 제한
```

- 평년값과 상황 패턴은 `tools/build_climate.py`가 `dataset/`의 KMA 자료로 만들어 `js/climate-kma.js`에 넣습니다.
- 체감온도(PET · UTCI)는 계산하지 않습니다. 시뮬레이터는 기온 · 습도 · 풍속 · 강우(와 해 높이로 계산한 조도)만 만듭니다.
- 모든 값은 **모의값**이며, 캐노피 기준값(강풍 4.5 m/s 등)은 **시연용 예시값**입니다.

## 파일

| 경로 | 내용 |
|---|---|
| `index.html`, `css/`, `js/` | 앱 소스 (`js/`의 모든 코드는 `window.WS` 네임스페이스를 씀) |
| `js/climate.js` | 월 · 시각 → 평년 날씨, 짧은 변동, 해 높이 · 조도 |
| `js/situations.js` | 날씨 상황 7가지의 재생 계획 (사례 패턴, 자막, 자동 재생 순서) |
| `js/control.js` | 캐노피 · 조명 반응 규칙 (강풍 → 접힘, 비 → 펼침) |
| `js/climate-kma.js` | 자동 생성 KMA 통계 · 패턴 (직접 고치지 않음) |
| `js/scene.js` | 거리 · 캐노피 · 보행자 일러스트 |
| `dist/weather-simulator.html` | 위 파일을 폰트까지 한 파일로 묶은 실행본 |
| `tools/build_climate.py` | KMA 자료 → `js/climate-kma.js` (numpy · pandas · scipy, conda env `weather_env` — 파이프라인의 자료 로더를 씀) |
| `tools/build_standalone.py` | 소스 → `dist/weather-simulator.html` (Python 표준 라이브러리만) |
| `tools/make_fonts.py` | 앱에 쓰인 글자만 담은 폰트 서브셋 (fontTools, conda env `weather_env`) |
| `tests/verify_simulator.py` | 자동 확인 (Playwright) |

소스를 고친 뒤에는 `python tools/build_standalone.py`로 실행본을 다시 만드세요.
문구에 새 글자가 생기면 먼저 `python tools/make_fonts.py`를 실행합니다.

폰트: Noto Sans KR / Noto Sans CJK KR 서브셋 (SIL Open Font License 1.1), `fonts/LICENSE-NotoSansCJK.txt`.
