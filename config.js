/*
 * ▶ 우장산역 사거리(1179) 방향 매핑 — 아직 확정 안 됨. 현장에서 확인하면 여기만 바꾸세요.
 *   현재 추정: ET·WT = 강서로 건너기, NT·ST = 옆길 건너기.
 *   북쪽/남쪽, 서쪽/동쪽이 각각 어느 방향 값인지는 모름 → 반대면 서로 바꿔 넣으세요.
 */
const INTERSECTION_1179 = { gangseoNorth: "ET", gangseoSouth: "WT", sideWest: "NT", sideEast: "ST" };

/*
 * GreenWalk 설정 파일 — 경로·거리·좌표는 여기서만 고치면 됩니다.
 *
 * ▶ crosswalks: 횡단보도 목록 (id·방향은 signal_table.json / T-Data 와 같아야 함)
 *    - length_m : 횡단보도 길이                                   // 직접 입력
 *    - lat, lon : 지도에 표시할 위치 (횡단보도 가운데)               // 직접 입력
 *    - axis     : 건너는 방향. "ew" = 동↔서(강서로 건너기), "ns" = 남↔북(옆길 건너기)
 *                 GPS로 "건넜는지" 판단할 때 씁니다.
 *    - labelSide: 지도에서 신호 표시를 점의 어느 쪽에 그릴지 (n/s/e/w, 겹침 방지용)
 *
 * ▶ routes: 각 경로는 "구간(segments)" 목록입니다. 위에서 아래 순서로 걷습니다.
 *    - { type: "walk", label, distance_m }  : 걷는 구간                 // 직접 입력
 *    - { type: "crosswalk", ref: "키" }     : crosswalks 의 횡단보도
 *   첫 번째 걷는 구간(출발 → 첫 횡단보도)은 GPS 위치가 잡히면
 *   "현재 위치 → 횡단보도 직선거리 × 1.2" 로 자동으로 바뀝니다.
 *
 * ▶ 거리·횡단보도 길이는 실제 값으로 채웠습니다(DISTANCES_ARE_EXAMPLES: false).
 *   횡단보도 좌표는 signal_table.json 의 교차로 좌표라서, 우장산역(1179) 횡단보도 4개는 같은 점입니다.
 *   (지도에서는 labelSide 로 신호 표시를 사방으로 벌려 그림. 각 횡단보도의 실제 위치를 넣으면 더 정확해짐)
 *   교회 좌표는 아직 추정값(⑤ 915 좌표)입니다.
 * ▶ 집 주소·좌표는 넣지 마세요. 출발점은 항상 "현재 위치"입니다.
 */
window.GREENWALK_CONFIG = {
  // 신호표 파일(실시간 값이 없을 때 쓰는 예측값). 일요일 데이터로 바꿀 때는 같은 이름으로 교체.
  signalTableUrl: "signal_table.json",
  // 실시간 신호 중간 서버 (Vercel 함수 api/signal.js)
  signalApiUrl: "/api/signal",

  // 거리 값을 실제로 채웠으면 false 로 바꾸세요. (true 인 동안 화면에 "예시 거리" 경고)
  DISTANCES_ARE_EXAMPLES: false,

  // 교회 좌표 (지도 표시, 마지막 구간 GPS 거리 계산용)
  church: { label: "교회", lat: 37.5459669, lon: 126.83657 },           // 직접 입력, 추정값 (지금은 ⑤ 915 좌표)

  crosswalks: {
    daiso: {
      label: "③ 다이소 앞 횡단보도 (강서로)", short: "③ 다이소 앞 강서로",
      crosswalk_id: 21179, direction: "ET", axis: "ew", labelSide: "e",
      length_m: 28,                                                        // 직접 입력
      lat: 37.54949, lon: 126.8363497,                                     // signal_table.json 교차로 좌표 (21179)
    },
    gangseoNorth: {
      label: "④ 사거리 북쪽 강서로", short: "④ 북쪽 강서로",
      crosswalk_id: 1179, direction: INTERSECTION_1179.gangseoNorth, axis: "ew", labelSide: "n",
      length_m: 28,                                                        // 직접 입력
      lat: 37.5479585, lon: 126.8363561,                                   // signal_table.json 교차로 좌표 (1179)
    },
    gangseoSouth: {
      label: "④ 사거리 남쪽 강서로", short: "④ 남쪽 강서로",
      crosswalk_id: 1179, direction: INTERSECTION_1179.gangseoSouth, axis: "ew", labelSide: "s",
      length_m: 28,                                                        // 직접 입력
      lat: 37.5479585, lon: 126.8363561,                                   // signal_table.json 교차로 좌표 (1179)
    },
    sideWest: {
      label: "④ 사거리 서쪽 옆길", short: "④ 서쪽 옆길",
      crosswalk_id: 1179, direction: INTERSECTION_1179.sideWest, axis: "ns", labelSide: "w",
      length_m: 23,                                                        // 직접 입력
      lat: 37.5479585, lon: 126.8363561,                                   // signal_table.json 교차로 좌표 (1179)
    },
    sideEast: {
      label: "④ 사거리 동쪽 옆길", short: "④ 동쪽 옆길",
      crosswalk_id: 1179, direction: INTERSECTION_1179.sideEast, axis: "ns", labelSide: "e",
      length_m: 23,                                                        // 직접 입력
      lat: 37.5479585, lon: 126.8363561,                                   // signal_table.json 교차로 좌표 (1179)
    },
    church915: {
      label: "⑤ 교회 앞 횡단보도", short: "⑤ 교회 앞",
      crosswalk_id: 915, direction: "SW", axis: "ew", labelSide: "w",
      length_m: 25,                                                        // 직접 입력
      lat: 37.5459669, lon: 126.83657,                                     // signal_table.json 교차로 좌표 (915)
    },
  },

  routes: [
    {
      id: "A", name: "경로 A",
      segments: [
        { type: "walk", label: "출발 → ③ 다이소 앞", distance_m: 605 },         // 직접 입력
        { type: "crosswalk", ref: "daiso" },
        { type: "walk", label: "③ → ④ 동쪽 옆길", distance_m: 146 },            // 직접 입력
        { type: "crosswalk", ref: "sideEast" },
        { type: "walk", label: "④ 동쪽 옆길 → 교회", distance_m: 336 },         // 직접 입력
      ],
    },
    {
      id: "B-1", name: "경로 B-1",
      segments: [
        { type: "walk", label: "출발 → ④ 북쪽 강서로", distance_m: 751 },       // 직접 입력
        { type: "crosswalk", ref: "gangseoNorth" },
        { type: "walk", label: "④ 북쪽 → 동쪽 옆길", distance_m: 0 },          // 직접 입력
        { type: "crosswalk", ref: "sideEast" },
        { type: "walk", label: "④ 동쪽 옆길 → 교회", distance_m: 336 },         // 직접 입력
      ],
    },
    {
      id: "B-2", name: "경로 B-2",
      segments: [
        { type: "walk", label: "출발 → ④ 서쪽 옆길", distance_m: 751 },         // 직접 입력
        { type: "crosswalk", ref: "sideWest" },
        { type: "walk", label: "④ 서쪽 옆길 → 남쪽 강서로", distance_m: 0 },   // 직접 입력
        { type: "crosswalk", ref: "gangseoSouth" },
        { type: "walk", label: "④ 남쪽 강서로 → 교회", distance_m: 336 },       // 직접 입력
      ],
    },
    {
      id: "C", name: "경로 C",
      segments: [
        { type: "walk", label: "출발 → ④ 서쪽 옆길", distance_m: 751 },         // 직접 입력
        { type: "crosswalk", ref: "sideWest" },
        { type: "walk", label: "④ 서쪽 옆길 → ⑤ 교회 앞", distance_m: 230 },    // 직접 입력
        { type: "crosswalk", ref: "church915" },
        { type: "walk", label: "⑤ → 교회", distance_m: 60 },                    // 직접 입력
      ],
    },
  ],

  // 우장산역 사거리에서 건너는 순서 비교 (같은 사거리, 순서만 다른 두 경로)
  orderCompare: { place: "우장산역 사거리", routes: ["B-1", "B-2"] },

  SAFETY_MARGIN_SEC: 5,          // 건널 수 있음 = 남은 초록 ≥ 길이 ÷ 평소 속도 + 이 값
  GPS_DISTANCE_FACTOR: 1.2,      // GPS 직선거리 보정
  GUIDE_START_M_DEFAULT: 100,    // 안내 시작 거리 기본값 (설정에서 바꿀 수 있음)
  POLL_INTERVAL_MS: 10000,        // 실시간 신호 요청 간격 (그 사이에는 1초씩 줄여 표시)
  POLL_VERIFIED_INTERVAL_MS: 60000, // 이어서 계산이 3번 연속 맞은 교차로는 이 간격으로만 확인
  VERIFY_STREAK: 3,              //   (틀리면 다시 POLL_INTERVAL_MS)
  ANCHOR_MAX_SEC: 3600,          // 실시간 기준점으로 이어서 계산하는 최대 시간 (마지막 확인 뒤 60분, 신호표 구간 끝에서도 끊음)
  SIGNAL_BIAS_SEC: 0.7,          // 실시간 남은 시간은 실제보다 약 0.7초 일찍 0이 됨 → 초록 시작/끝 시각에 더함
                                 //   (signal_table.json 의 phase_sec 에는 이 보정이 이미 들어 있음)
  // 감응식(주기가 들쭉날쭉한) 신호: 신호표(signal_table.json)의 directions[DIR].actuated 가 true 이거나,
  // crosswalks 의 항목에 actuated: true 를 넣으면 신호표 예측·이어서 계산 없이 실시간(20초 이내)만 씁니다.
  // (실시간 관측으로 들쭉날쭉함이 보이면 앱이 자동으로 감응식으로 판단합니다)
  LIVE_MAX_AGE_SEC: 20,          // 이보다 오래된 실시간 값은 "실시간"이 아님 → 이어서 계산 / 예상
  DAILY_CALL_LIMIT: 1000,        // T-Data 개발 계정 하루 한도 (설정 화면 표시용)
  DAILY_CALL_STOP: 900,          // 오늘 호출 수가 이 값을 넘게 되면 그날은 실시간 요청 중단 → 예상값
  IDLE_WINDOW_MS: 5 * 60 * 1000, // 이 시간 동안
  IDLE_RADIUS_M: 30,             // 이 거리 안에만 있었으면 "제자리" → 실시간 요청 쉼 (움직이면 다시)
  GUIDE_HOLD_MS: 8000,           // 한 번 바꾼 안내는 최소 이 시간 유지

  // 걷는 속도 허용 범위 (km/h)
  speedLimitsKmh: { min: 2, max: 8 },
};
