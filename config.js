/*
 * - 우장산역 사거리(1179) 방향 매핑 — 아직 확정 안 됨. 현장에서 확인하면 여기만 바꾸세요.
 *   현재 추정: ET·WT = 강서로 건너기, NT·ST = 옆길 건너기.
 *   북쪽/남쪽, 서쪽/동쪽이 각각 어느 방향 값인지는 모름 → 반대면 서로 바꿔 넣으세요.
 */
const INTERSECTION_1179 = { gangseoNorth: "ET", gangseoSouth: "WT", sideWest: "NT", sideEast: "ST" };

/*
 * - ① 명덕고교입구(3162) 방향 매핑 — 추정, 현장 확인 필요.
 *   ET = 북쪽 강서로 횡단보도, WT = 남쪽 강서로 횡단보도 로 추정. 반대면 서로 바꿔 넣으세요.
 *   경로에는 남쪽 횡단보도만 씁니다(북쪽은 지도에서도 뺌).
 */
const INTERSECTION_3162 = { north: "ET", south: "WT" };

/*
 * - 지도 좌표 (전부 추정값 — 현장에서 확인하면 여기 숫자만 고치세요)
 *   횡단보도 위치, 경로 선(path)이 모두 이 값으로 만들어집니다.
 *   위도(lat) 0.0001 ≈ 11 m, 경도(lon) 0.0001 ≈ 8.8 m
 */
const GEO = {
  LON_W: 126.83625,       // 강서로 서쪽 인도 경도
  LON_E: 126.83647,       // 강서로 동쪽 인도 경도
  LAT_3: 37.54949,        // ③ 다이소 앞 횡단보도 위도 (서쪽-동쪽으로 건넘)
  LAT_4N: 37.54812,       // ④ 북쪽 강서로 횡단보도 위도 (서쪽-동쪽)
  LAT_4S: 37.54780,       // ④ 남쪽 강서로 횡단보도 위도 (서쪽-동쪽)
  LON_4W: 126.83618,      // ④ 서쪽 옆길 횡단보도 경도 (남-북으로 건넘)
  LON_4E: 126.83653,      // ④ 동쪽 옆길 횡단보도 경도 (남-북으로 건넘)
  LAT_4SIDE: 37.54796,    // ④ 옆길 횡단보도 가운데 위도
  SIDE_HALF: 0.0001,      // 옆길 횡단보도 반 길이 (위도 0.0001 ≈ 11 m → 전체 약 22 m)
  LAT_5: 37.54597,        // ⑤ 교회 북쪽 횡단보도 위도 (서쪽-동쪽)
  LAT_1: 37.55244,        // ① 명덕고교입구 남쪽 횡단보도 위도 (서쪽-동쪽)
  LAT_2: 37.55080,        // ② 내발산초교앞 횡단보도 위도 (서쪽-동쪽)
};
const LON_MID = (GEO.LON_W + GEO.LON_E) / 2;            // 강서로 가운데 (강서로 횡단보도 표시 위치)
const LAT_SIDE_N = GEO.LAT_4SIDE + GEO.SIDE_HALF;       // 옆길 횡단보도 북쪽 끝
const LAT_SIDE_S = GEO.LAT_4SIDE - GEO.SIDE_HALF;       // 옆길 횡단보도 남쪽 끝
const CHURCH = { lat: 37.5459669, lon: 126.83657 };     // 교회 (동쪽 인도 쪽) — 직접 입력, 추정값
// 강서로에 닿는 지점 (경로 선의 시작). 경로마다 다름:
//   A·B-1·B-2·C = ③ 서쪽 끝(추정), D = ② 서쪽 끝, E = ① 서쪽 끝
// ※ 집 좌표는 넣지 마세요. 집 → 이 지점은 GPS 가 있을 때만(1.5km 이내) 현재 위치에서 점선으로 그립니다.
const JOIN = [GEO.LAT_3, GEO.LON_W];
const JOIN_D = [GEO.LAT_2, GEO.LON_W];
const JOIN_E = [GEO.LAT_1, GEO.LON_W];

/*
 * GreenWalk 설정 파일 — 경로·거리·좌표는 여기서만 고치면 됩니다.
 *
 * - crosswalks: 횡단보도 목록 (id·방향은 signal_table.json / T-Data 와 같아야 함)
 *    - length_m : 횡단보도 길이                                   // 직접 입력
 *    - lat, lon : 횡단보도 가운데 (지도 표시, GPS 건넘 판단)         // 위 GEO 로 계산
 *    - ends     : 횡단보도 양 끝 [[lat, lon], [lat, lon]] (지도에 횡단보도를 짧은 선으로 그림)
 *    - axis     : 건너는 방향. "ew" = 동-서(강서로 건너기), "ns" = 남-북(옆길 건너기)
 *    - labelSide: 지도에서 신호 표시를 점의 어느 쪽에 그릴지 (n/s/e/w, 겹침 방지용)
 *
 * - routes: 각 경로는 "구간(segments)" 목록입니다. 위에서 아래 순서로 걷습니다.
 *    - { type: "walk", label, distance_m }  : 걷는 구간 (계산용, 화면에는 글로 보여 주지 않음)  // 직접 입력
 *    - { type: "crosswalk", ref: "키" }     : crosswalks 의 횡단보도
 *    - path   : 지도에 그릴 선 [[lat, lon], ...] — 강서로에 닿는 지점(JOIN)부터 교회까지
 *    - bubble : 말풍선("추천 16분") 위치 { at: [lat, lon], side: "ne"|"nw"|"se"|"sw"|"e"|"w" }
 *   첫 번째 걷는 구간(출발 → 첫 횡단보도)은 GPS 위치가 잡히면
 *   "현재 위치 → 횡단보도 직선거리 × 1.2" 로 자동으로 바뀝니다.
 * - 집 주소·좌표는 넣지 마세요. 출발점은 항상 "현재 위치"입니다.
 */
window.GREENWALK_CONFIG = {
  // 신호표 파일(실시간 값이 없을 때 쓰는 예측값)
  signalTableUrl: "signal_table.json",
  // 실시간 신호 중간 서버 (Vercel 함수 api/signal.js)
  signalApiUrl: "/api/signal",

  // 지도 타일 CARTO Voyager 의 API 키 (2026-09-25 부터 필요, 비상업 월 500만 요청까지 무료).
  //   carto.com/basemaps/apikey 에서 발급 → dashboard 에서 "웹사이트 제한"에 이 앱 주소를 넣은 뒤 여기에 붙여 넣으세요.
  //   지도 타일 키는 브라우저에 그대로 보이는 값입니다(T-Data 키·비밀 코드와 다름). 비어 있으면 OpenStreetMap 기본 타일.
  CARTO_BASEMAP_KEY: "",
  // 카카오맵 JavaScript 키: 공개용(브라우저에 그대로 보임)이고 카카오 개발자 콘솔에서 도메인 제한
  // (https://greenwalk.vercel.app, http://localhost:8766) 이 걸려 있어 여기 둬도 됨. 비밀 키 아님
  KAKAO_JS_KEY: "ca6896e91273c85d9d15350d4a1735bd",
  KAKAO_TIMEOUT_MS: 3000,        // 이 시간 안에 카카오맵이 안 뜨면 Leaflet(OpenStreetMap) 지도로 대체

  // 거리 값을 실제로 채웠으면 false 로 바꾸세요. (true 인 동안 화면에 "예시 거리" 경고)
  DISTANCES_ARE_EXAMPLES: false,

  // 교회 좌표 (지도 표시, 마지막 구간 GPS 거리 계산용) — 위 CHURCH 에서 고치세요
  church: { label: "강서성결교회", lat: CHURCH.lat, lon: CHURCH.lon },
  GANGSEO_LON_W: GEO.LON_W,     // 강서로 서쪽 인도선 경도 (집 → 시작점 골목길 선을 이 선 서쪽에서 끊음)
  ARRIVE_RADIUS_M: 30,           // 교회에서 이 거리 안에 들어오면 안내를 끝냄(도착)
  DEPART_TIMEOUT_MS: 8000,       // "출발하기" 실시간 확인을 기다리는 최대 시간

  crosswalks: {
    daiso: {
      label: "③ 다이소 앞 횡단보도 (강서로)", short: "③ 다이소 앞 강서로",
      crosswalk_id: 21179, direction: "ET", axis: "ew", labelSide: "e",
      length_m: 28,                                                        // 직접 입력
      lat: GEO.LAT_3, lon: LON_MID,
      ends: [[GEO.LAT_3, GEO.LON_W], [GEO.LAT_3, GEO.LON_E]],
    },
    gangseoNorth: {
      label: "④ 사거리 북쪽 강서로", short: "④ 북쪽 강서로",
      crosswalk_id: 1179, direction: INTERSECTION_1179.gangseoNorth, axis: "ew", labelSide: "n",
      length_m: 28,                                                        // 직접 입력
      lat: GEO.LAT_4N, lon: LON_MID,
      ends: [[GEO.LAT_4N, GEO.LON_W], [GEO.LAT_4N, GEO.LON_E]],
    },
    gangseoSouth: {
      label: "④ 사거리 남쪽 강서로", short: "④ 남쪽 강서로",
      crosswalk_id: 1179, direction: INTERSECTION_1179.gangseoSouth, axis: "ew", labelSide: "s",
      length_m: 28,                                                        // 직접 입력
      lat: GEO.LAT_4S, lon: LON_MID,
      ends: [[GEO.LAT_4S, GEO.LON_W], [GEO.LAT_4S, GEO.LON_E]],
    },
    sideWest: {
      label: "④ 사거리 서쪽 옆길", short: "④ 서쪽 옆길",
      crosswalk_id: 1179, direction: INTERSECTION_1179.sideWest, axis: "ns", labelSide: "w",
      length_m: 23,                                                        // 직접 입력
      lat: GEO.LAT_4SIDE, lon: GEO.LON_4W,
      ends: [[LAT_SIDE_N, GEO.LON_4W], [LAT_SIDE_S, GEO.LON_4W]],
    },
    sideEast: {
      label: "④ 사거리 동쪽 옆길", short: "④ 동쪽 옆길",
      crosswalk_id: 1179, direction: INTERSECTION_1179.sideEast, axis: "ns", labelSide: "e",
      length_m: 23,                                                        // 직접 입력
      lat: GEO.LAT_4SIDE, lon: GEO.LON_4E,
      ends: [[LAT_SIDE_N, GEO.LON_4E], [LAT_SIDE_S, GEO.LON_4E]],
    },
    myeongdeokSouth: {
      label: "① 명덕고교입구 남쪽 횡단보도 (강서로)", short: "① 명덕고교입구",
      crosswalk_id: 3162, direction: INTERSECTION_3162.south, axis: "ew", labelSide: "e",
      length_m: 28,                                                        // 직접 입력
      lat: GEO.LAT_1, lon: LON_MID,
      ends: [[GEO.LAT_1, GEO.LON_W], [GEO.LAT_1, GEO.LON_E]],
    },
    naebalsan: {
      label: "② 내발산초교앞 횡단보도 (강서로)", short: "② 내발산초교앞",
      crosswalk_id: 1091, direction: "WT", axis: "ew", labelSide: "e",
      length_m: 28,                                                        // 직접 입력
      lat: GEO.LAT_2, lon: LON_MID,
      ends: [[GEO.LAT_2, GEO.LON_W], [GEO.LAT_2, GEO.LON_E]],
    },
    // ⑤ 교회 북쪽 횡단보도 (915). SW 가 북쪽 횡단보도인지는 추정 — 현장 확인 필요.
    //   남쪽 횡단보도·지도에 없는 횡단보도는 넣지 않음 (돌아가는 길이라 경로만 길어짐)
    church915: {
      label: "⑤ 교회 북쪽 횡단보도", short: "⑤ 교회 북쪽",
      crosswalk_id: 915, direction: "SW", axis: "ew", labelSide: "w",
      length_m: 25,                                                        // 직접 입력
      lat: GEO.LAT_5, lon: LON_MID,
      ends: [[GEO.LAT_5, GEO.LON_W], [GEO.LAT_5, GEO.LON_E]],
    },
  },

  routes: [
    {
      // 서쪽 인도로 ③ 도착 → ③ 건넘 → 동쪽 인도로 남쪽 → ④ 동쪽 옆길 건넘 → 교회
      id: "A", name: "경로 A",
      segments: [
        { type: "walk", label: "출발 → ③ 다이소 앞", distance_m: 605 },         // 직접 입력
        { type: "crosswalk", ref: "daiso" },
        { type: "walk", label: "③ → ④ 동쪽 옆길", distance_m: 146 },            // 직접 입력
        { type: "crosswalk", ref: "sideEast" },
        { type: "walk", label: "④ 동쪽 옆길 → 교회", distance_m: 336 },         // 직접 입력
      ],
      path: [JOIN, [GEO.LAT_3, GEO.LON_E], [LAT_SIDE_N, GEO.LON_E], [LAT_SIDE_N, GEO.LON_4E],
        [LAT_SIDE_S, GEO.LON_4E], [LAT_SIDE_S, GEO.LON_E], [GEO.LAT_5, GEO.LON_E], [CHURCH.lat, CHURCH.lon]],
      bubble: { at: [GEO.LAT_3, GEO.LON_W], side: "w" },
    },
    {
      // 서쪽 인도로 ④ 도착 → 북쪽 강서로 건넘 → 동쪽 옆길 건넘 → 교회
      id: "B-1", name: "경로 B-1",
      segments: [
        { type: "walk", label: "출발 → ④ 북쪽 강서로", distance_m: 751 },       // 직접 입력
        { type: "crosswalk", ref: "gangseoNorth" },
        { type: "walk", label: "④ 북쪽 → 동쪽 옆길", distance_m: 0 },          // 직접 입력
        { type: "crosswalk", ref: "sideEast" },
        { type: "walk", label: "④ 동쪽 옆길 → 교회", distance_m: 336 },         // 직접 입력
      ],
      path: [JOIN, [GEO.LAT_4N, GEO.LON_W], [GEO.LAT_4N, GEO.LON_E], [LAT_SIDE_N, GEO.LON_4E],
        [LAT_SIDE_S, GEO.LON_4E], [LAT_SIDE_S, GEO.LON_E], [GEO.LAT_5, GEO.LON_E], [CHURCH.lat, CHURCH.lon]],
      bubble: { at: [GEO.LAT_4N, GEO.LON_E], side: "ne" },
    },
    {
      // 서쪽 인도로 ④ 도착 → 서쪽 옆길 건넘 → 남쪽 강서로 건넘 → 교회
      id: "B-2", name: "경로 B-2",
      segments: [
        { type: "walk", label: "출발 → ④ 서쪽 옆길", distance_m: 751 },         // 직접 입력
        { type: "crosswalk", ref: "sideWest" },
        { type: "walk", label: "④ 서쪽 옆길 → 남쪽 강서로", distance_m: 0 },   // 직접 입력
        { type: "crosswalk", ref: "gangseoSouth" },
        { type: "walk", label: "④ 남쪽 강서로 → 교회", distance_m: 336 },       // 직접 입력
      ],
      path: [JOIN, [LAT_SIDE_N, GEO.LON_W], [LAT_SIDE_N, GEO.LON_4W], [LAT_SIDE_S, GEO.LON_4W],
        [GEO.LAT_4S, GEO.LON_W], [GEO.LAT_4S, GEO.LON_E], [GEO.LAT_5, GEO.LON_E], [CHURCH.lat, CHURCH.lon]],
      bubble: { at: [GEO.LAT_4S, GEO.LON_E], side: "se" },
    },
    {
      // 서쪽 인도로 ④ 도착 → 서쪽 옆길 건넘 → 서쪽 인도로 ⑤ → ⑤ 건넘 → 교회
      id: "C", name: "경로 C",
      segments: [
        { type: "walk", label: "출발 → ④ 서쪽 옆길", distance_m: 751 },         // 직접 입력
        { type: "crosswalk", ref: "sideWest" },
        { type: "walk", label: "④ 서쪽 옆길 → ⑤ 교회 북쪽", distance_m: 230 },    // 직접 입력
        { type: "crosswalk", ref: "church915" },
        { type: "walk", label: "⑤ → 교회", distance_m: 60 },                    // 직접 입력
      ],
      path: [JOIN, [LAT_SIDE_N, GEO.LON_W], [LAT_SIDE_N, GEO.LON_4W], [LAT_SIDE_S, GEO.LON_4W],
        [LAT_SIDE_S, GEO.LON_W], [GEO.LAT_5, GEO.LON_W], [GEO.LAT_5, GEO.LON_E], [CHURCH.lat, CHURCH.lon]],
      bubble: { at: [37.5470, GEO.LON_W], side: "w" },
    },
    {
      // 서쪽 인도로 ② 도착 → ② 건넘 → 동쪽 인도로 남쪽 → ④ 동쪽 옆길 건넘 → 교회
      id: "D", name: "경로 D",
      segments: [
        { type: "walk", label: "출발 → ② 내발산초교앞", distance_m: 520 },     // 직접 입력 (카카오 경로)
        { type: "crosswalk", ref: "naebalsan" },
        { type: "walk", label: "② → ④ 동쪽 옆길", distance_m: 305 },            // 직접 입력
        { type: "crosswalk", ref: "sideEast" },
        { type: "walk", label: "④ 동쪽 옆길 → 교회", distance_m: 336 },         // 직접 입력
      ],
      path: [JOIN_D, [GEO.LAT_2, GEO.LON_E], [LAT_SIDE_N, GEO.LON_E], [LAT_SIDE_N, GEO.LON_4E],
        [LAT_SIDE_S, GEO.LON_4E], [LAT_SIDE_S, GEO.LON_E], [GEO.LAT_5, GEO.LON_E], [CHURCH.lat, CHURCH.lon]],
      bubble: { at: [37.5501, GEO.LON_E], side: "e" },
    },
    {
      // 서쪽 인도로 ① 남쪽 도착 → ① 건넘 → 동쪽 인도로 남쪽 → ④ 동쪽 옆길 건넘 → 교회
      id: "E", name: "경로 E",
      segments: [
        { type: "walk", label: "출발 → ① 명덕고교입구", distance_m: 459 },     // 직접 입력 (카카오 도보 경로)
        { type: "crosswalk", ref: "myeongdeokSouth" },
        { type: "walk", label: "① → ④ 동쪽 옆길", distance_m: 487 },            // 직접 입력
        { type: "crosswalk", ref: "sideEast" },
        { type: "walk", label: "④ 동쪽 옆길 → 교회", distance_m: 336 },         // 직접 입력
      ],
      path: [JOIN_E, [GEO.LAT_1, GEO.LON_E], [LAT_SIDE_N, GEO.LON_E], [LAT_SIDE_N, GEO.LON_4E],
        [LAT_SIDE_S, GEO.LON_4E], [LAT_SIDE_S, GEO.LON_E], [GEO.LAT_5, GEO.LON_E], [CHURCH.lat, CHURCH.lon]],
      bubble: { at: [37.5517, GEO.LON_E], side: "e" },
    },
  ],

  SAFETY_MARGIN_SEC: 5,          // 건널 수 있음 = 남은 초록 ≥ 길이 ÷ 평소 속도 + 이 값
  GPS_DISTANCE_FACTOR: 1.2,      // GPS 직선거리 보정
  GPS_GUIDE_ACCURACY_M: 100,     // 안내 모드에서는 GPS 정확도가 이 안이면 내 위치 기준 (경로 카드 화면은 60m)
  GPS_MAX_FROM_START_M: 1500,    // GPS 위치가 경로 첫 지점에서 이보다 멀면 GPS 거리 대신 config 거리("집 출발 기준")
  GUIDE_START_M_DEFAULT: 100,    // 안내 시작 거리 기본값 (설정에서 바꿀 수 있음)
  POLL_INTERVAL_MS: 10000,        // 실시간 신호 요청 간격 (그 사이에는 1초씩 줄여 표시)
  POLL_VERIFIED_INTERVAL_MS: 60000, // 이어서 계산이 3번 연속 맞은 교차로는 이 간격으로만 확인
  VERIFY_STREAK: 3,              //   (틀리면 다시 POLL_INTERVAL_MS)
  ANCHOR_MAX_SEC: 3600,          // 실시간 기준점으로 이어서 계산하는 최대 시간 (마지막 확인 뒤 60분, 신호표 구간 끝에서도 끊음)
  SIGNAL_BIAS_SEC: 0.7,          // 실시간 남은 시간은 실제보다 약 0.7초 일찍 0이 됨 → 초록 시작/끝 시각에 더함
                                 //   (signal_table.json 의 phase_sec 에는 이 보정이 이미 들어 있음)
  // 감응식(주기가 들쭉날쭉한) 신호: 신호표(signal_table.json)의 directions[DIR].actuated 가 true 인 방향은
  // 신호표 예측·이어서 계산 없이 실시간(20초 이내)만 씁니다. (지금 신호표는 전부 false)
  LIVE_MAX_AGE_SEC: 20,          // 이보다 오래된 실시간 값은 "실시간"이 아님 → 이어서 계산 / 예상
  DAILY_CALL_LIMIT: 1000,        // T-Data 개발 계정 하루 한도 (설정 화면 표시용)
  DAILY_CALL_STOP: 900,          // 오늘 호출 수가 이 값을 넘게 되면 그날은 실시간 요청 중단 → 예상값
  IDLE_WINDOW_MS: 5 * 60 * 1000, // 이 시간 동안
  IDLE_RADIUS_M: 30,             // 이 거리 안에만 있었으면 "제자리" → 실시간 요청 쉼 (움직이면 다시)
  GUIDE_HOLD_MS: 8000,           // 한 번 바꾼 안내는 최소 이 시간 유지

  // 걷는 속도 허용 범위 (km/h)
  speedLimitsKmh: { min: 2, max: 8 },
};
