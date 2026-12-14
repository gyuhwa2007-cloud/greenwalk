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
 * - 지도 좌표: 이름 붙은 점 [위도 lat, 경도 lon] — 횡단보도 양 끝, 옆길 모서리, 교회
 *   경로 선(path)과 횡단보도 표시(ends)는 모두 아래 이름으로 만들어집니다. 선 모양만 바뀌고 거리(m)·횡단보도 길이는 그대로.
 *   처음 값: OpenStreetMap(2026-12 Overpass)의 강서로 중심선에서 도로에 수직으로 양쪽 15m(인도),
 *     횡단보도 가운데 = OSM 횡단보도 점(④) 또는 예전 추정 위도(①②③⑤), signal_table.json 교차로 좌표 참고.
 *   → tools/points.html (카카오맵) 에서 점을 끌어 실제 인도·횡단보도에 맞춘 뒤, 나온 POINTS(·VIA) 코드를 여기에 통째로 붙여 넣으세요.
 *   이름: ①②③⑤ W/E = 강서로 횡단보도 서쪽/동쪽 끝 (경로 시작점 = 집에서 오는 골목길이 강서로에 닿는 지점: A=③W, B-1=④북W, B-2·C=④NW, D=②W, E=①W)
 *         ④북·④남 W/E = 우장산역 사거리 북쪽/남쪽 강서로 횡단보도, ④서옆·④동옆 N/S = 서쪽/동쪽 옆길 횡단보도 북쪽/남쪽 끝
 *         ④NW·NE·SW·SE = 사거리 네 모서리(강서로 인도와 옆길이 만나는 곳)
 *   ※ 집 주소·좌표는 넣지 마세요.
 */
const POINTS = {
  "①W": [37.5524387, 126.8361899],
  "①E": [37.5524413, 126.8365302],
  "②W": [37.5508023, 126.8361595],
  "②E": [37.5507977, 126.8364997],
  "③W": [37.5494900, 126.8361499],
  "③E": [37.5494900, 126.8364901],
  "④북W": [37.5481222, 126.8361497],
  "④북E": [37.5481222, 126.8364899],
  "④NW": [37.5480734, 126.8361497],
  "④NE": [37.5480734, 126.8364899],
  "④서옆N": [37.5480732, 126.8361432],
  "④서옆S": [37.5478664, 126.8361432],
  "④동옆N": [37.5480734, 126.8365307],
  "④동옆S": [37.5478666, 126.8365307],
  "④SW": [37.5478665, 126.8361498],
  "④SE": [37.5478666, 126.8364900],
  "④남W": [37.5477677, 126.8361499],
  "④남E": [37.5477679, 126.8364901],
  // ⑤ = OSM 횡단보도 점 node 5321129065 (37.5458018, 126.8366203, 강서로 위 crossing=marked) 에서
  //     OSM 강서로 중심선(way 517278695)에 수직으로 양쪽 12.5m (length_m 25 의 양 끝)
  "⑤W": [37.5457597, 126.8364888],
  "⑤E": [37.5458439, 126.8367518],
  // 강서로가 ④ 남쪽에서 동쪽으로 휘는 구간: OSM 강서로 중심선(way 517278695) 꼭짓점에서 수직으로 15m 떨어진 인도 점
  "강서W1": [37.5471688, 126.8361501],
  "강서W2": [37.5467482, 126.8361707],
  "강서W3": [37.5464390, 126.8362221],
  "강서W4": [37.5461296, 126.8362978],
  "강서W5": [37.5459270, 126.8363846], // 강서로41길이 강서로에 붙는 곳
  "강서E1": [37.5471712, 126.8364899],
  "강서E2": [37.5467718, 126.8365093],
  "강서E3": [37.5464810, 126.8365579],
  "강서E4": [37.5462104, 126.8366222],
  "강서E5": [37.5460160, 126.8367056],
  // 교회 = OSM 건물 way 477484969 (강서성결교회, building=church, 강서로 218) 의 강서로 쪽(서쪽) 벽 가운데.
  //   OSM 에 입구(entrance) 점은 없어서 길에 닿는 벽 가운데를 씀: (37.5457202, 126.8369648)–(37.5453425, 126.8372094) 의 중점
  "교회": [37.5455314, 126.8370871],
};
/* 휘어진 길 중간 점: "앞 점>뒤 점": [중간 점 이름, ...] (앞 점에서 뒤 점 쪽 순서, 거꾸로 지나가도 자동으로 뒤집음). tools/points.html 이 만들어 줌 */
const VIA = {
  "④남W>⑤W": ["강서W1", "강서W2", "강서W3", "강서W4", "강서W5"],
  "④남E>⑤E": ["강서E1", "강서E2", "강서E3", "강서E4", "강서E5"],
};

/*
 * GreenWalk 설정 파일 — 경로·거리·좌표는 여기서만 고치면 됩니다.
 *
 * - crosswalks: 횡단보도 목록 (id·방향은 signal_table.json / T-Data 와 같아야 함)
 *    - length_m : 횡단보도 길이                                   // 직접 입력
 *    - cw("이름", "이름"): 양 끝 점(POINTS) → ends(지도에 짧은 선), lat·lon = 가운데(지도 표시, GPS 건넘 판단)
 *    - axis     : 건너는 방향. "ew" = 동-서(강서로 건너기), "ns" = 남-북(옆길 건너기)
 *    - labelSide: 지도에서 신호 표시를 점의 어느 쪽에 그릴지 (n/s/e/w, 겹침 방지용)
 *
 * - routes: 각 경로는 "구간(segments)" 목록입니다. 위에서 아래 순서로 걷습니다.
 *    - { type: "walk", label, distance_m }  : 걷는 구간 (계산용, 화면에는 글로 보여 주지 않음)  // 직접 입력
 *    - { type: "crosswalk", ref: "키" }     : crosswalks 의 횡단보도
 *    - route([이름, ...]): 지도에 그릴 선 — 첫 횡단보도 바로 앞 서쪽 인도 점(경로 시작점)부터 교회까지 POINTS 이름 순서
 *    - bubble : 말풍선("추천 16분") 위치 { at: [lat, lon], side: "ne"|"nw"|"se"|"sw"|"e"|"w" }
 *   첫 번째 걷는 구간(출발 → 첫 횡단보도)은 GPS 위치가 잡히면
 *   "현재 위치 → 횡단보도 직선거리 × 1.2" 로 자동으로 바뀝니다.
 * - 집 주소·좌표는 넣지 마세요. 출발점은 항상 "현재 위치"입니다.
 */
window.GREENWALK_CONFIG = (function () {
  /** 이름 → [lat, lon] (없는 이름이면 바로 알려 줌) */
  const P = (name) => {
    const p = POINTS[name];
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new Error("config.js POINTS 에 없는 점: " + name);
    return [p[0], p[1]];
  };
  /** 두 점 사이 중간 점 이름들 (VIA, 거꾸로 지나가면 뒤집음) */
  const viaBetween = (a, b) => (VIA[a + ">" + b] || (VIA[b + ">" + a] || []).slice().reverse());
  /** 이름 목록 → 선 [[lat, lon], ...] (사이사이 중간 점 포함) */
  const line = (names) => names.flatMap((n, i) => (i ? viaBetween(names[i - 1], n) : []).map(P).concat([P(n)]));
  const mid = (a, b) => [(P(a)[0] + P(b)[0]) / 2, (P(a)[1] + P(b)[1]) / 2];
  /** 횡단보도 모양: 양 끝 이름 → ends, 가운데(지도 표시·GPS 건넘 판단) */
  const cw = (w, e) => ({ endNames: [w, e], ends: [P(w), P(e)], lat: mid(w, e)[0], lon: mid(w, e)[1] });
  /** 경로 선: 이름 목록 → path (pathNames 는 tools/points.html 이 선을 다시 그릴 때 씀) */
  const route = (names) => ({ pathNames: names, path: line(names) });
  // 강서로 서쪽 인도 (북 → 남): 집 → 시작점 골목길 선을 이 선 서쪽에서 끊고 이 선을 따라 시작점까지
  const SIDEWALK_W = ["①W", "②W", "③W", "④북W", "④NW", "④SW", "④남W", "⑤W"];

  return {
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

  // 교회 좌표 (지도 표시, 마지막 구간 GPS 거리 계산용) — 위 POINTS 의 "교회" 에서 고치세요
  church: { label: "강서성결교회", lat: P("교회")[0], lon: P("교회")[1] },
  // 강서로 서쪽 인도선 (점들을 이은 선, 북 → 남): 집 → 시작점 골목길 선을 이 선 서쪽에서 끊고 이 선을 따라 시작점까지
  GANGSEO_SIDEWALK_W: line(SIDEWALK_W),
  // 좌표 맞추기 페이지(tools/points.html)가 읽는 값
  POINTS, VIA, SIDEWALK_W_NAMES: SIDEWALK_W,
  ARRIVE_RADIUS_M: 30,           // 교회에서 이 거리 안에 들어오면 안내를 끝냄(도착)
  DEPART_TIMEOUT_MS: 12000,      // "출발하기" 실시간 확인을 기다리는 최대 시간 (서버의 T-Data 대기 8초 + 여유)

  crosswalks: {
    daiso: {
      label: "③ 다이소 앞 횡단보도 (강서로)", short: "③ 다이소 앞 강서로",
      crosswalk_id: 21179, direction: "ET", axis: "ew", labelSide: "e",
      length_m: 28,                                                        // 직접 입력
      ...cw("③W", "③E"),
    },
    gangseoNorth: {
      label: "④ 사거리 북쪽 강서로", short: "④ 북쪽 강서로",
      crosswalk_id: 1179, direction: INTERSECTION_1179.gangseoNorth, axis: "ew", labelSide: "n",
      length_m: 28,                                                        // 직접 입력
      ...cw("④북W", "④북E"),
    },
    gangseoSouth: {
      label: "④ 사거리 남쪽 강서로", short: "④ 남쪽 강서로",
      crosswalk_id: 1179, direction: INTERSECTION_1179.gangseoSouth, axis: "ew", labelSide: "s",
      length_m: 28,                                                        // 직접 입력
      ...cw("④남W", "④남E"),
    },
    sideWest: {
      label: "④ 사거리 서쪽 옆길", short: "④ 서쪽 옆길",
      crosswalk_id: 1179, direction: INTERSECTION_1179.sideWest, axis: "ns", labelSide: "w",
      length_m: 23,                                                        // 직접 입력
      ...cw("④서옆N", "④서옆S"),
    },
    sideEast: {
      label: "④ 사거리 동쪽 옆길", short: "④ 동쪽 옆길",
      crosswalk_id: 1179, direction: INTERSECTION_1179.sideEast, axis: "ns", labelSide: "e",
      length_m: 23,                                                        // 직접 입력
      ...cw("④동옆N", "④동옆S"),
    },
    myeongdeokSouth: {
      label: "① 명덕고교입구 남쪽 횡단보도 (강서로)", short: "① 명덕고교입구",
      crosswalk_id: 3162, direction: INTERSECTION_3162.south, axis: "ew", labelSide: "e",
      length_m: 28,                                                        // 직접 입력
      ...cw("①W", "①E"),
    },
    naebalsan: {
      label: "② 내발산초교앞 횡단보도 (강서로)", short: "② 내발산초교앞",
      crosswalk_id: 1091, direction: "WT", axis: "ew", labelSide: "e",
      length_m: 28,                                                        // 직접 입력
      ...cw("②W", "②E"),
    },
    // ⑤ 교회 북쪽 횡단보도 (915). SW 가 북쪽 횡단보도인지는 추정 — 현장 확인 필요.
    //   남쪽 횡단보도·지도에 없는 횡단보도는 넣지 않음 (돌아가는 길이라 경로만 길어짐)
    church915: {
      label: "⑤ 교회 북쪽 횡단보도", short: "⑤ 교회 북쪽",
      crosswalk_id: 915, direction: "SW", axis: "ew", labelSide: "w",
      length_m: 25,                                                        // 직접 입력
      ...cw("⑤W", "⑤E"),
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
      ...route(["③W", "③E", "④북E", "④NE", "④동옆N", "④동옆S", "④SE", "④남E", "⑤E", "교회"]),
      bubble: { at: P("③W"), side: "w" },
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
      ...route(["④북W", "④북E", "④동옆N", "④동옆S", "④SE", "④남E", "⑤E", "교회"]),
      bubble: { at: P("④북E"), side: "ne" },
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
      ...route(["④NW", "④서옆N", "④서옆S", "④남W", "④남E", "⑤E", "교회"]),
      bubble: { at: P("④남E"), side: "se" },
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
      ...route(["④NW", "④서옆N", "④서옆S", "④SW", "④남W", "⑤W", "⑤E", "교회"]),
      bubble: { at: mid("④남W", "⑤W"), side: "w" },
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
      ...route(["②W", "②E", "③E", "④북E", "④NE", "④동옆N", "④동옆S", "④SE", "④남E", "⑤E", "교회"]),
      bubble: { at: mid("②E", "③E"), side: "e" },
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
      ...route(["①W", "①E", "②E", "③E", "④북E", "④NE", "④동옆N", "④동옆S", "④SE", "④남E", "⑤E", "교회"]),
      bubble: { at: mid("①E", "②E"), side: "e" },
    },
  ],

  SAFETY_MARGIN_SEC: 5,          // 건널 수 있음 = 남은 초록 ≥ 길이 ÷ 평소 속도 + 이 값
  GPS_DISTANCE_FACTOR: 1.2,      // GPS 직선거리 보정
  GPS_GUIDE_ACCURACY_M: 100,     // 안내 모드에서는 GPS 정확도가 이 안이면 내 위치 기준 (경로 카드 화면은 60m)
  GPS_MAX_FROM_START_M: 1500,    // (지도) GPS 위치가 경로 첫 지점에서 이보다 멀면 경로 맞추기에 내 위치를 넣지 않음
  // 안내 시작 전(첫 화면·경로 카드)은 항상 "집에서 출발" 로 계산. 안내시작은 집과 교회 "사이"에서만:
  GUIDE_HOME_RADIUS_M: 200,      //   집에서 이 거리 안, 또는
  GUIDE_CORRIDOR_M: 150,         //   어떤 경로든 전체 선(집 → 골목길 → 강서로 경로 → 교회)에서 이 거리 안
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
  LIVE_STALE_SEC: 300,           // 측정 시각(observedAt)이 이보다(5분) 오래된 응답은 아예 버림 → status "stale" (안내 중 알림)
  DAILY_CALL_LIMIT: 1000,        // T-Data 개발 계정 하루 한도 (설정 화면 표시용)
  DAILY_CALL_STOP: 900,          // 오늘 호출 수가 이 값을 넘게 되면 그날은 실시간 요청 중단 → 예상값
  IDLE_WINDOW_MS: 5 * 60 * 1000, // 이 시간 동안
  IDLE_RADIUS_M: 30,             // 이 거리 안에만 있었으면 "제자리" → 실시간 요청 쉼 (움직이면 다시)
  GUIDE_HOLD_MS: 8000,           // 한 번 바꾼 안내는 최소 이 시간 유지

  // 걷는 속도 허용 범위 (km/h)
  speedLimitsKmh: { min: 2, max: 8 },
  };
})();
