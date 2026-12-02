# GreenWalk

집에서 교회까지 횡단보도 신호를 고려해 가장 빨리 도착하는 경로를 알려 주는 정적 웹앱.

## 파일
| 파일 | 역할 |
|---|---|
| `index.html`, `style.css` | 화면 (모바일 세로, 한국어) |
| `app.js` | 화면 전환, 속도 설정(GPS/직접 입력), 결과 표시 |
| `calc.js` | 계산 로직(순수 함수). 신호 상태, 대기 시간, 경로 계산 |
| `config.js` | **경로·거리 설정. 직접 고치는 파일** |
| `signal_table.json` | 신호표. 같은 이름으로 교체하면 됨 (일요일 데이터 등) |
| `test.html` | `calc.js` 테스트. 브라우저로 열면 실행 |

## 처음 할 일
1. `config.js`의 `distance_m`, `length_m`를 실제 거리로 채우기 (`// 직접 입력` 표시).
2. 다 채웠으면 `DISTANCES_ARE_EXAMPLES: false`로 변경.
3. 경로 B 방향이 `WT`이면 `direction: "WT"`로 변경.

## 실행
- `fetch`로 신호표를 읽기 때문에 `index.html`을 파일로 직접 열면 동작하지 않음. 웹 서버로 열어야 함.
  - PC 확인용: 폴더에서 `python -m http.server 8000` → `http://localhost:8000`
  - GPS 측정은 https에서만 동작 → GitHub Pages에 올려서 휴대폰으로 사용.
- GitHub Pages: 저장소에 이 폴더 파일들을 올리고 Settings → Pages에서 브랜치 지정.

## 계산 규칙 요약
- 신호: `(sod - phase_sec) % cycle_sec == 0`일 때 초록 시작, `green_sec` 동안 유지.
- 그 시간대 값이 없으면 가장 가까운 시간대 값 사용 → "신호 데이터 추정" 표시.
- 남은 초록 ≥ 횡단보도 길이 ÷ 속도이면 바로 건넘, 아니면 다음 초록까지 대기. (뛰기 안내 없음)
- 기다리는 중에 정시가 지나면 새 시간대 신호 값으로 다시 계산.
