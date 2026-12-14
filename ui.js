/*
 * 이 파일이 하는 일: 화면 — 첫 화면(출발하기) → 실시간 확인 중 → 경로 카드 → 안내 모드, 설정, 1초마다 계산·그리기, 앱 시작
 *  - 공통 상태(S)와 화면 도우미를 window.GreenWalkApp 에 두고 map.js(지도) · poll.js(실시간 요청)와 함께 씀
 *  - 집 위치는 이 휴대폰 localStorage 에만 저장하고 어떤 서버로도 보내지 않음
 *    (주소로 찾기만 주소 글자를 OpenStreetMap Nominatim 에 한 번 보냄, 주소 글자는 저장하지 않음.
 *     집 저장 때 한 번 OSRM 도보 길찾기에 집·시작점 좌표만 보내 골목길 선을 받아 localStorage 에 둠)
 *  - "뛰세요" 안내는 없음
 */
(function () {
  "use strict";

  const C = window.GreenWalkCalc;
  const CFG = window.GREENWALK_CONFIG;
  const A = (window.GreenWalkApp = {});   // map.js · poll.js 와 나눠 쓰는 것들
  const KEYS = {
    speeds: "greenwalk.speeds",       // { normal: {mps, source, runs?}, fast: {...} }
    oldSpeed: "greenwalk.speed",      // 1번째 버전 저장값 (평소 속도로 옮김)
    code: "greenwalk.accessCode",
    guideM: "greenwalk.guideStartM",
    home: "greenwalk.home",           // { lat, lon } 만 (주소 글자 없음)
    voice: "greenwalk.voice",         // "0" = 음성 끔 (기본 켬)
    legs: "greenwalk.homeLegs",       // { home, legs: { "lat,lon": [[lat, lon]...] | null } } 집 → 시작점 골목길
    legsRetry: "greenwalk.legsRetry", // { date, count } 앱을 열 때 골목길 자동 다시 받기 (하루 3번까지)
  };
  const LEG_TIMEOUT_MS = 5000;
  const LEG_RETRY_PER_DAY = 3;
  const LEG_CLOSE_SEC = 5;         // 골목길 후보 걷는 시간 차이가 이 안이면 강서로에 더 북쪽 점에서 나오는 후보
  const LEG_DEFAULT_MPS = 4.5 / 3.6; // 골목길 비교: 평소 속도를 아직 저장 안 했을 때 (4.5km/h)
  const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search?format=json&countrycodes=kr&limit=1&q=";
  const GPS_MAX_ACCURACY_M = 30;   // 측정·건넘 판단에 쓰는 최소 정확도
  const GPS_USE_ACCURACY_M = 60;   // 남은 거리 계산에 쓰는 최소 정확도 (경로 카드 화면. 안내 모드는 CFG.GPS_GUIDE_ACCURACY_M)
  const GPS_STALE_MS = 30000;
  const GPS_MIN_STEP_M = 5;
  const GPS_MIN_SEC = 20;
  const GPS_MIN_DIST_M = 15;
  const GPS_MAX_RUNS = 3;

  // ───────────────────────── 화면 도우미 ─────────────────────────
  const $ = (id) => document.getElementById(id);
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function showMsg(el, text, kind) {
    el.textContent = text;
    el.className = "notice " + (kind || "");
    el.hidden = !text;
  }
  function setHtml(el, html) { if (el.innerHTML !== html) el.innerHTML = html; } // 깜빡임 방지
  function setText(el, text) { if (el.textContent !== text) el.textContent = text; }
  const kmh1 = (mps) => C.mpsToKmh(mps).toFixed(1);

  // ───────────────────────── 설정 읽기 ─────────────────────────
  let ROUTES = [];
  try {
    ROUTES = C.resolveRoutes(CFG);
  } catch (e) {
    showMsg($("global-msg"), e.message, "error");
  }
  const CW_KEYS = Object.keys(CFG.crosswalks);

  // ───────────────────────── 상태 (메모리에만) ─────────────────────────
  const S = {
    table: null,
    sig: {},               // "id:DIR" → 관측 기록(track): 기준점·연속 검증 수 (signal.js updateTrack)
    stateObs: {},          // "id:DIR" → { t, state } 남은 시간 "모름"(36001)으로 상태만 받은 것
    clockOffsetMs: 0,
    api: { status: "idle", badCode: null },
    // nextDue: 교차로별 다음 확인 시각 (안내 모드에서만 씀)
    poll: { ids: [], nextDue: {}, inflight: false, idle: false, quotaBlocked: false },
    // 화면 단계: "cover"(첫 화면, 호출 없음) / "loading"(출발하기 → 실시간 1회) / "results"(경로 카드) / "guide"(안내)
    phase: "cover",
    departAt: 0,           // 출발하기를 누른 시각 (도착 때 걸린 시간)
    liveFailed: false,     // 출발하기·다시 계산 때 실시간을 못 받음 → 신호표로 계산
    allNoinfo: false,      // 모든 경로에 신호 정보 없는 횡단보도가 있음
    voice: { lastKind: null }, wakeLock: null,
    samples: [],           // 최근 5분 위치 기록 (제자리 판단용, 저장하지 않음)
    pos: null,             // { lat, lon, acc, t } — 저장하지 않음
    gpsError: "",
    passed: [],            // 건넌 횡단보도 키
    tracks: {},
    best: { id: null, since: 0 },
    // 사람이 고른 경로(없으면 추천), 지도를 맞춘 경로, 보이게 넘긴 카드
    sel: { manualId: null, fittedId: null, shownCardId: null },
    lastSel: null,
    mode: "browse",        // "browse" = 경로 카드 / "guide" = 안내 모드
    guide: null, guideKey: "",
    // 지도 (map.js)
    map: null, markers: {}, lines: {}, me: null, meAcc: null, arrows: null, arrowPath: [], arrowKey: "",
    homeLayer: null, homeKey: "",
    legs: null,            // 집 → 경로 시작점 골목길 (localStorage 에서 읽은 것)
  };

  /** 지금 시각 (서버 시각에 맞춘 ms, KST 하루 중 초) */
  function clockNow() {
    const nowMs = Date.now() + S.clockOffsetMs;
    return { nowMs, nowSod: C.kstSecondsOfDay(new Date(nowMs)) };
  }

  // ───────────────────────── localStorage ─────────────────────────
  function loadSpeeds() {
    let v = null;
    try { v = JSON.parse(localStorage.getItem(KEYS.speeds)); } catch { v = null; }
    if (!v) {
      // 1번째 버전 값이 있으면 평소 속도로 옮김
      try {
        const old = JSON.parse(localStorage.getItem(KEYS.oldSpeed));
        if (old && old.mps > 0) {
          v = { normal: old };
          localStorage.setItem(KEYS.speeds, JSON.stringify(v));
        }
      } catch { /* 무시 */ }
    }
    v = v || {};
    return {
      normal: v.normal && v.normal.mps > 0 ? v.normal : null,
      fast: v.fast && v.fast.mps > 0 ? v.fast : null,
    };
  }
  /** 속도 저장. 문제가 있으면 오류 문장을 돌려주고 저장하지 않음 */
  function saveSpeed(target, obj) {
    const cur = loadSpeeds();
    const next = { ...cur, [target]: { ...obj, savedAt: new Date().toISOString() } };
    const err = C.validateSpeeds(
      next.normal ? C.mpsToKmh(next.normal.mps) : null,
      next.fast ? C.mpsToKmh(next.fast.mps) : null,
      CFG.speedLimitsKmh);
    if (err) return err;
    localStorage.setItem(KEYS.speeds, JSON.stringify(next));
    return null;
  }
  const loadCode = () => localStorage.getItem(KEYS.code) || "";
  function loadGuideM() {
    const v = Number(localStorage.getItem(KEYS.guideM));
    return v >= 30 && v <= 300 ? v : CFG.GUIDE_START_M_DEFAULT;
  }
  /** 집 좌표 (없으면 null). 좌표만 저장, 주소 글자는 저장하지 않음 */
  function loadHome() {
    try { return C.cleanHome(JSON.parse(localStorage.getItem(KEYS.home))); } catch { return null; }
  }
  function saveHome(lat, lon) {
    const h = C.cleanHome({ lat, lon });
    if (!h) return false;
    localStorage.setItem(KEYS.home, JSON.stringify(h));
    S.homeKey = "";
    return true;
  }
  function loadLegs() {
    try { const v = JSON.parse(localStorage.getItem(KEYS.legs)); return v && v.legs ? v : null; } catch { return null; }
  }
  /** 경로 시작점들: 이름(③W·②W·①W) + 지금 config 좌표 (A·B·C = ③W, D = ②W, E = ①W) */
  const routeStarts = () => ROUTES.filter((r) => r.path && r.path.length && r.pathNames)
    .map((r) => ({ name: r.pathNames[0], at: r.path[0] }));

  /** 동네 횡단보도 (OpenStreetMap, crossings.json: 위치 + 신호등 있음/없음) — 골목길 비교용, 한 번만 읽음 */
  let osmCrossings = null;
  async function loadOsmCrossings() {
    if (osmCrossings) return osmCrossings;
    try {
      const res = await fetch(CFG.crossingsUrl || "crossings.json", { cache: "no-cache" });
      const j = await res.json();
      osmCrossings = (j.crossings || []).map((c) => ({ lat: c[0], lon: c[1], signal: !!c[2] }));
    } catch { osmCrossings = []; }
    return osmCrossings;
  }
  /** 골목길 시간 계산에 쓰는 것: 동네 횡단보도, 신호 모델(지금 시각), 평소 속도 */
  async function legContext() {
    const crossings = await loadOsmCrossings();
    try { await A.tableReady; } catch { /* 신호표 없음 */ }
    const { nowMs, nowSod } = clockNow();
    let modelFor = null;
    try { if (S.table) modelFor = A.signalModels(nowMs, nowSod).modelFor; } catch { modelFor = null; }
    const sp = loadSpeeds().normal;
    return { crossings, modelFor, nowMs, nowSod, marginSec: CFG.SAFETY_MARGIN_SEC,
      speedMps: sp ? sp.mps : LEG_DEFAULT_MPS, speedSaved: !!sp };
  }
  /** 골목길 하나의 거리·걷기·대기·합계 */
  function legStats(line, ctx) {
    const xs = C.legCrossings(line, CFG.crosswalks, ctx.crossings);
    return C.legTiming(line, xs, CFG.crosswalks, ctx);
  }

  /**
   * 집 → 각 경로 시작점 골목길을 OSRM 도보 길찾기로 받음 (5초 넘으면 포기 → 직선 점선)
   *  시작점마다 후보를 전부 계산해 "시간"이 가장 적은 쪽을 씀 (geo.js legCandidates):
   *   (가) 집 → 시작점 그대로
   *   (나) 시작점보다 북쪽의 서쪽 인도 점(SIDEWALK_W 순서상 앞: ①W·②W·③W·④북W) 하나하나: 집 → 그 점 → 서쪽 인도를 따라 시작점
   *   시간 = 걷는 거리 ÷ 평소 속도 (신호 대기는 빼고 걷는 시간만). 거리에는 강서로 인도에 시작점보다 남쪽에서 닿아 되돌아오는 거리(지나침)도 들어감
   *   5초 이내 차이면 강서로에 더 북쪽 점에서 나오는 후보. OSRM 은 목표 점마다 한 번만 (최대 SIDEWALK_W 점 수 = 8번)
   *  force: 집을 새로 저장함 → 전부 다시. 아니면 없거나·시작점 좌표가 바뀌었거나·후보 비교 전에 받았거나·실패한 시작점만
   *  저장: legs["③W"] = { at: 받을 때의 시작점 좌표, line: 고른 선,
   *        cmp: { v: LEG_CMP_VERSION, cands: [{ via, distM, walkSec, totalSec, overshootM, addedM, ... }], chosen: via 이름, calcAt, speedMps, speedSaved } }
   *  보내는 것은 집·목표 점 좌표뿐, 받은 선은 localStorage 에만. 출발하기·안내 때는 부르지 않음. 사용자 안내 없이 조용히
   * @returns {Promise<{got, total}|null>}
   */
  let legsBusy = false;
  async function fetchHomeLegs(force) {
    const home = loadHome();
    if (!home || legsBusy) return null;
    let store = loadLegs();
    if (force || !store || !C.sameHome(store.home, home)) store = { home, legs: {} };
    // 예전 저장(좌표 키)·없어진 시작점은 버림
    const names = new Set(routeStarts().map((x) => x.name));
    store = { home: store.home, legs: Object.fromEntries(Object.entries(store.legs).filter(([k]) => names.has(k))) };
    const todo = C.legsToFetch(store, home, routeStarts(), { includeFailed: true, requireCmp: true });
    if (!todo.length) return null;
    legsBusy = true;
    try {
      const sw = CFG.GANGSEO_SIDEWALK_W;
      const got = {}; // 목표 점 이름 → OSRM 선 (같은 목표는 한 번만)
      const osrm = async (name, at) => {
        if (name in got) return got[name];
        let line = null;
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), LEG_TIMEOUT_MS);
        try {
          const res = await fetch(C.osrmFootUrl(home, at), { signal: ctl.signal, cache: "no-store" });
          const pts = res.ok ? C.parseOsrmLine(await res.json()) : null;
          if (pts) line = [[home.lat, home.lon], ...pts, [at[0], at[1]]];
        } catch { /* 실패·5초 넘음 → 직선 점선 */ }
        clearTimeout(timer);
        got[name] = line;
        return line;
      };
      const ctx = await legContext();
      const names = CFG.SIDEWALK_W_NAMES;
      for (const st of todo) {
        // 이 시작점의 후보 목표 점들(북 → 남, 마지막이 시작점)을 먼저 받아 둠
        const k = names.indexOf(st.name);
        const vias = (k < 0 ? [] : names.slice(0, k)).concat([st.name]);
        for (const via of vias) await osrm(via, via === st.name ? st.at : CFG.POINTS[via]);
        const res = C.legCandidates({ start: st, names, points: CFG.POINTS, sidewalk: sw, raw: (via) => got[via] || null,
          stats: (line) => legStats(line, ctx), speedMps: ctx.speedMps, closeSec: LEG_CLOSE_SEC });
        store.legs[st.name] = { at: [st.at[0], st.at[1]], line: res.chosen ? res.lines[res.chosen] : null,
          cmp: { v: C.LEG_CMP_VERSION, cands: res.cands, chosen: res.chosen, calcAt: ctx.nowMs, speedMps: ctx.speedMps, speedSaved: ctx.speedSaved } };
      }
      if (C.sameHome(loadHome(), home)) {
        try { localStorage.setItem(KEYS.legs, JSON.stringify(store)); } catch { /* 저장 공간 부족 */ }
        S.legs = store;
        if (!$("screen-settings").hidden) renderLegsDetail();
      }
    } finally {
      legsBusy = false;
      S.homeKey = "";
    }
    const vals = Object.values(store.legs);
    return { got: vals.filter((v) => v && v.line).length, total: vals.length };
  }
  /**
   * 앱을 열 때 조용히 골목길 받기:
   *  저장이 없거나 시작점 좌표가 바뀐(POINTS 수정)·두 길 비교 전에 받은 시작점이 있으면 → 하루 제한 없이 바로
   *  실패(직선 점선)한 시작점만 있으면 → 하루 3번까지
   */
  function retryHomeLegsOnOpen() {
    const home = loadHome();
    const todo = home ? C.legsToFetch(loadLegs(), home, routeStarts(), { includeFailed: true, requireCmp: true }) : [];
    if (!todo.length) return;
    if (todo.every((t) => t.why === "failed")) {
      let rec = null;
      try { rec = JSON.parse(localStorage.getItem(KEYS.legsRetry)); } catch { rec = null; }
      const today = C.kstDateString(Date.now());
      if (!C.legsRetryAllowed(rec, today, LEG_RETRY_PER_DAY)) return;
      localStorage.setItem(KEYS.legsRetry, JSON.stringify(C.addCallCount(rec, today, 1)));
    }
    fetchHomeLegs(false);
  }
  /**
   * 지도용: 이 경로 시작점(이름)까지 저장된 골목길, 강서로 차도 안으로 들어간 부분을 정리해서
   * 없거나·실패했거나·받을 때와 시작점 좌표가 다르면 null → 직선 점선
   */
  function homeLeg(route) {
    const st = S.legs;
    if (!st || !route || !route.pathNames || !C.sameHome(st.home, loadHome())) return null;
    const start = route.path[0];
    const e = st.legs[route.pathNames[0]];
    if (!e || !e.line || !C.sameStart(e.at, start)) return null;
    return C.cleanLeg(e.line, start, CFG.GANGSEO_SIDEWALK_W);
  }
  /** 이 경로 시작점까지 고른 골목길 거리(m, 지나침 포함). 없거나·실패·시작점이 바뀌었으면 null → config 거리 */
  function homeLegM(route) {
    const st = S.legs;
    if (!st || !route || !route.pathNames || !C.sameHome(st.home, loadHome())) return null;
    const e = st.legs[route.pathNames[0]];
    if (!e || !e.line || !e.cmp || !Array.isArray(e.cmp.cands) || !C.sameStart(e.at, route.path[0])) return null;
    const c = e.cmp.cands.find((x) => x && x.via === e.cmp.chosen && !x.failed);
    return c && Number.isFinite(c.distM) ? c.distM : null;
  }
  /** 경로 전체 선: 집 → 골목길(없으면 직선) → 강서로 경로 → 교회 (안내 시작 "사이" 판단용) */
  function fullLine(route) {
    const home = loadHome();
    const leg = homeLeg(route);
    return (leg || (home ? [[home.lat, home.lon]] : [])).concat(route.path);
  }
  const voiceOn = () => localStorage.getItem(KEYS.voice) !== "0";
  function sourceText(sp) {
    if (!sp) return "";
    if (sp.source === "gps") return `GPS 측정값 (${sp.runs ? sp.runs.length : "?"}회 평균)`;
    return "직접 입력값";
  }
  const kmhText = (sp) => (sp ? `${kmh1(sp.mps)} km/h` : "미설정");

  // ───────────────────────── 화면 전환 ─────────────────────────
  function show(screen) {
    for (const n of ["cover", "loading", "main", "settings"]) $("screen-" + n).hidden = screen !== n;
    if (screen === "settings") { renderSettings(); renderGpsInfo(); }
    if (screen === "cover") renderCover();
    if (screen !== "settings") closeSheet();
    if (screen === "main") {
      setTimeout(() => {
        if (!S.map) return;
        S.map.invalidateSize();
        fitSelected();
      }, 50);
      tick();
    }
    window.scrollTo(0, 0);
  }
  /** 설정에서 돌아갈 화면: 경로·안내 중이면 지도, 아니면 첫 화면 */
  const backScreen = () => (S.phase === "results" || S.phase === "guide" ? "main" : "cover");
  $("btn-settings").addEventListener("click", () => show("settings"));
  $("btn-cover-settings").addEventListener("click", () => show("settings"));
  $("btn-cover-goto").addEventListener("click", () => show("settings"));
  $("btn-back").addEventListener("click", () => show(backScreen()));

  // ───────────────────────── 첫 화면 ─────────────────────────
  /** 출발: 집 (저장됨) / 도착: 강서성결교회. 집 위치·평소 속도가 없으면 출발하기를 막고 설정으로 안내 */
  function renderCover() {
    const home = loadHome();
    $("cover-from").textContent = home ? "집 (저장됨)" : "집";
    $("cover-to").textContent = CFG.church.label;
    const need = !home ? "설정에서 집 위치를 먼저 저장해 주세요"
      : !loadSpeeds().normal ? "설정에서 평소 속도를 먼저 저장해 주세요" : "";
    $("cover-need").hidden = !need;
    $("cover-need-text").textContent = need;
    $("btn-depart").disabled = !!need;
  }

  /**
   * 출발하기: 지금이 출발 시각. 제자리여도 경로의 교차로 5곳을 실시간으로 딱 한 번 부름(최대 12초)
   * → 실패하면 신호표로 계산 → 6개 경로 계산·추천 → 지도·카드. 이 화면에서는 더 부르지 않음
   */
  async function depart() {
    if (!loadHome() || !loadSpeeds().normal) { renderCover(); return; }
    S.departAt = Date.now();
    S.passed = []; S.tracks = {}; S.guide = null; S.best = { id: null, since: 0 };
    S.sel = { manualId: null, fittedId: null, shownCardId: null };
    S.phase = "loading";
    setMapOnly(false);
    show("loading");
    await A.tableReady;
    // 실시간 확인과 지도(카카오 → 안 되면 Leaflet, 최대 3초) 준비를 같이 기다림
    const [ok] = await Promise.all([A.departCall(), A.mapReady]);
    S.liveFailed = !ok;
    S.phase = "results";
    show("main");
    // 처음 지도: 지도 크기가 잡힌 뒤 추천 경로 전체(집 → 교회)가 보이게 한 번 더 맞춤
    setTimeout(() => {
      if (!S.map || S.phase !== "results") return;
      S.map.invalidateSize();
      if (S.sel.fittedId) A.fitRoute(S.sel.fittedId);
    }, 300);
  }
  $("btn-depart").addEventListener("click", depart);

  // ───────────────────────── 설정 화면 ─────────────────────────
  /** 설정 목록의 오른쪽 현재 값 */
  function renderSettings() {
    const sp = loadSpeeds();
    $("v-home").textContent = loadHome() ? "저장됨" : "없음";
    $("btn-home-clear").disabled = !loadHome();
    $("v-normal").textContent = kmhText(sp.normal);
    $("v-fast").textContent = kmhText(sp.fast);
    $("set-voice").checked = voiceOn();
    $("v-guidem").textContent = `${loadGuideM()} m`;
    $("v-code").textContent = loadCode() ? "저장됨" : "없음";
    const passed = S.passed.length ? S.passed.map((k) => CFG.crosswalks[k].short).join(", ") : "없음";
    $("passed-list").textContent = S.passed.length ? `${S.passed.length}곳` : "없음";
    $("passed-detail").textContent = passed;
    renderLegsDetail();
    $("v-data").textContent = dataSummary();
    updateQuotaUi();
  }
  /** "v3 · 13일" (신호표 버전 · 관측한 날 수) */
  function dataSummary() {
    const t = S.table;
    if (!t) return "-";
    const du = t.days_used || {};
    const days = ["weekday", "saturday", "sunday"].reduce((n, k) => n + (du[k] || []).length, 0);
    return `v${t.version || "?"}` + (days ? ` · ${days}일` : "");
  }

  // ── 아래에서 올라오는 시트 (줄을 누르면 그 줄 내용만) ──
  const SHEET_TITLES = { home: "집 위치", guidem: "안내 시작 거리", code: "비밀 코드",
    data: "신호 데이터", passed: "건넌 횡단보도", help: "화면 보는 법", legs: "골목길 비교" };
  let sheetKind = "", sheetSeq = 0;
  function openSheet(kind, opts) {
    sheetKind = kind;
    sheetSeq++;
    document.querySelectorAll("#set-sheet [data-sheet]").forEach((el) => { el.hidden = el.dataset.sheet !== kind; });
    $("ss-title").textContent = kind === "speed" ? targetName(opts && opts.target) : SHEET_TITLES[kind] || "";
    for (const id of ["home-msg", "mp-msg", "guide-msg", "code-msg"]) showMsg($(id), "", "");
    $("set-backdrop").hidden = false;
    $("set-sheet").hidden = false;
    if (kind === "home") openHomePick(null, null);
    if (kind === "speed") openSpeed(opts && opts.target);
    if (kind === "code") { $("code-input").value = ""; $("code-input").placeholder = loadCode() ? "저장됨 · 바꾸려면 새로 입력" : "비밀 코드"; }
    if (kind === "guidem") $("guide-m").value = loadGuideM();
    if (kind === "legs") renderLegsDetail();
  }
  function closeSheet() {
    if (gps.watchId !== null) stopGpsWatch();
    closeHomePick();
    sheetKind = "";
    $("set-backdrop").hidden = true;
    $("set-sheet").hidden = true;
  }
  /** 저장한 뒤 잠깐 결과를 보여 주고 시트 닫기 */
  function closeSheetSoon() {
    const seq = sheetSeq;
    renderSettings();
    setTimeout(() => { if (sheetSeq === seq && sheetKind) closeSheet(); }, 800);
  }
  document.querySelectorAll("[data-open]").forEach((b) => {
    b.addEventListener("click", () => openSheet(b.dataset.open, { target: b.dataset.target }));
  });
  $("btn-ss-close").addEventListener("click", closeSheet);
  $("set-backdrop").addEventListener("click", closeSheet);
  $("set-voice").addEventListener("change", () => {
    localStorage.setItem(KEYS.voice, $("set-voice").checked ? "1" : "0");
    renderVoiceBtn();
  });

  /** 설정의 "오늘 호출 수: N / 1000" 과 화면 위 한도 표시 */
  function updateQuotaUi() {
    const n = A.usageToday();
    setText($("usage-count"), `${n} / ${CFG.DAILY_CALL_LIMIT}`);
    $("quota-banner").hidden = !(S.poll.quotaBlocked || !C.canCallApi(n, 1, CFG.DAILY_CALL_STOP));
  }

  // 비밀 코드
  $("btn-code-save").addEventListener("click", () => {
    const v = $("code-input").value.trim();
    // HTTP 헤더로 보내므로 영문·숫자·기호만
    if (!/^[\x21-\x7E]{4,128}$/.test(v)) {
      showMsg($("code-msg"), "4자 이상, 영문·숫자·기호만 쓸 수 있어요.", "error");
      return;
    }
    localStorage.setItem(KEYS.code, v);
    S.api.badCode = null;
    showMsg($("code-msg"), "저장했어요. 실시간 신호를 확인하는 중…", "ok");
    renderSettings();
    // 코드 확인은 교차로 하나만 (호출 줄이기)
    A.pollSignals(S.poll.ids.length ? S.poll.ids.slice(0, 1) : A.IDS.slice(0, 1)).then(() => {
      updateQuotaUi();
      if (S.poll.quotaBlocked) showMsg($("code-msg"), "저장했어요. 오늘 실시간 한도를 거의 다 써서 확인은 내일 돼요.", "warn");
      else if (S.api.status === "unauthorized") showMsg($("code-msg"), "비밀 코드가 맞지 않아요. 다시 확인해 주세요.", "error");
      else if (S.api.status === "ok") { showMsg($("code-msg"), "확인했어요. 실시간 신호를 받고 있어요.", "ok"); closeSheetSoon(); }
      else showMsg($("code-msg"), "저장했어요. (지금은 실시간 서버에 연결되지 않아 예상값을 써요)", "warn");
    });
  });

  // ── 집 위치: 지도에서 고르기 / 현재 위치로 저장 / 주소로 찾기 (좌표만 저장) ──
  const hp = { map: null, pin: null };
  function homeSaved(how) {
    showMsg($("home-msg"), `저장했어요 (${how})`, "ok");
    fetchHomeLegs(true); // 골목길: 바로 조용히 받기 (실패하면 직선 점선)
    closeSheetSoon();
  }
  function openHomePick(center, question) {
    $("home-pick-q").textContent = question || "길게 누르거나 십자에 맞추세요 · 좌표만 이 휴대폰에 저장";
    $("btn-home-here").textContent = question ? "네, 여기로 저장" : "여기로 저장";
    // 메인 지도와 같은 엔진 (카카오맵, 안 되면 Leaflet)
    const L = A.L || window.L;
    if (!L) return;
    const h = loadHome();
    const c = center || h || CFG.church;
    if (!hp.map) {
      hp.map = L.map("home-map", { zoomControl: true, attributionControl: true });
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(hp.map);
      // 길게 누르기(휴대폰) / 오른쪽 클릭 → 그 자리 바로 저장
      hp.map.on("contextmenu", (e) => { if (saveHome(e.latlng.lat, e.latlng.lng)) homeSaved("지도에서 고름"); });
    }
    if (hp.pin) { hp.pin.remove(); hp.pin = null; }
    if (question && center) {
      hp.pin = L.marker([center.lat, center.lon], { keyboard: false, interactive: false,
        icon: L.divIcon({ className: "home-icon", html: A.ICON_HOME, iconSize: [34, 34], iconAnchor: [17, 17] }) }).addTo(hp.map);
    }
    setTimeout(() => { hp.map.invalidateSize(); hp.map.setView([c.lat, c.lon], center || h ? 17 : 15); }, 30);
  }
  function closeHomePick() {
    if (hp.pin) { hp.pin.remove(); hp.pin = null; }
  }
  $("btn-home-here").addEventListener("click", () => {
    if (!hp.map) return;
    const c = hp.map.getCenter();
    if (saveHome(c.lat, c.lng)) homeSaved("지도에서 고름");
  });
  $("btn-home-gps").addEventListener("click", () => {
    const why = gpsUnavailable();
    if (why) { showMsg($("home-msg"), why + " 지도에서 고르기를 써 주세요.", "error"); return; }
    showMsg($("home-msg"), "위치를 찾는 중…", "");
    navigator.geolocation.getCurrentPosition((p) => {
      const acc = Math.round(p.coords.accuracy);
      if (!(p.coords.accuracy <= GPS_MAX_ACCURACY_M)) {
        showMsg($("home-msg"), `정확도가 ±${acc}m 라서 저장하지 않았어요 (30m 이내만). 지도에서 고르기를 써 주세요.`, "error");
        return;
      }
      if (saveHome(p.coords.latitude, p.coords.longitude)) homeSaved(`현재 위치 ±${acc}m`);
      else showMsg($("home-msg"), "위치가 올바르지 않아요. 지도에서 고르기를 써 주세요.", "error");
    }, (err) => {
      showMsg($("home-msg"), (err.code === 1 ? "위치 권한이 거부되었어요." : "위치를 가져오지 못했어요.") + " 지도에서 고르기를 써 주세요.", "error");
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  });
  /** 주소로 찾기: Nominatim 에 주소 글자만 한 번 보내고, 핀을 보여 "이 위치가 맞나요?" 확인 뒤 좌표만 저장 */
  $("btn-home-addr").addEventListener("click", async () => {
    const q = $("home-addr").value.trim();
    if (q.length < 2) { showMsg($("home-msg"), "주소를 입력해 주세요.", "error"); return; }
    $("btn-home-addr").disabled = true;
    showMsg($("home-msg"), "주소를 찾는 중…", "");
    try {
      const res = await fetch(NOMINATIM_URL + encodeURIComponent(q), { headers: { "Accept-Language": "ko" } });
      const list = res.ok ? await res.json() : [];
      const hit = Array.isArray(list) && list[0] && C.cleanHome({ lat: list[0].lat, lon: list[0].lon });
      if (!hit) {
        showMsg($("home-msg"), "주소를 찾지 못했어요. 지도에서 고르기로 직접 골라 주세요.", "warn");
        return;
      }
      $("home-addr").value = ""; // 주소 글자는 남기지 않음
      showMsg($("home-msg"), "", "");
      openHomePick(hit, "이 위치가 맞나요? 십자를 집에 맞추고 저장");
    } catch {
      showMsg($("home-msg"), "주소 검색에 연결하지 못했어요. 지도에서 고르기로 직접 골라 주세요.", "warn");
    } finally {
      $("btn-home-addr").disabled = false;
    }
  });
  $("btn-home-clear").addEventListener("click", () => {
    localStorage.removeItem(KEYS.home);
    localStorage.removeItem(KEYS.legs);
    S.legs = null;
    S.homeKey = "";
    showMsg($("home-msg"), "지웠어요", "ok");
    closeSheetSoon();
  });


  // 안내 시작 거리
  $("btn-guide-save").addEventListener("click", () => {
    const v = Math.round(Number($("guide-m").value));
    if (!(v >= 30 && v <= 300)) {
      showMsg($("guide-msg"), "30~300 m 사이로 입력해 주세요.", "error");
      return;
    }
    localStorage.setItem(KEYS.guideM, String(v));
    showMsg($("guide-msg"), `저장했어요: ${v} m`, "ok");
    closeSheetSoon();
  });

  // ── 속도 시트: 숫자 입력 + GPS로 재기 → "저장" 하나 ──
  const mp = { target: "normal" };
  const targetName = (t) => (t === "fast" ? "빠른 걸음 속도" : "평소 속도");

  function openSpeed(target) {
    if (gps.watchId !== null) stopGpsWatch();
    mp.target = target === "fast" ? "fast" : "normal";
    gps.runs = [];
    const cur = loadSpeeds()[mp.target];
    $("manual-kmh").value = cur ? kmh1(cur.mps) : "";
    $("sp-note").textContent = mp.target === "fast" ? "뛰지 않고 빠르게 걷는 속도 · 평소보다 커야 해요" : "보통 걸음은 약 4~5 km/h";
    $("sp-src").textContent = sourceText(cur);
    $("mp-gps").hidden = true;
    $("gps-live").hidden = true;
    renderGpsList();
  }
  $("btn-gps-toggle").addEventListener("click", () => {
    $("mp-gps").hidden = !$("mp-gps").hidden;
    if ($("mp-gps").hidden && gps.watchId !== null) stopGpsWatch();
  });

  /** 저장: 입력칸 값. GPS 로 2번 이상 잰 평균과 같으면 "GPS 측정값"으로 저장 */
  $("btn-speed-save").addEventListener("click", () => {
    const kmh = parseFloat($("manual-kmh").value);
    const lim = CFG.speedLimitsKmh;
    if (!isFinite(kmh) || kmh < lim.min || kmh > lim.max) {
      showMsg($("mp-msg"), `${lim.min}~${lim.max} km/h 사이로 입력해 주세요.`, "error");
      return;
    }
    const avg = gps.runs.length >= 2 ? C.averageSpeed(gps.runs) : null;
    const byGps = avg !== null && Math.abs(C.mpsToKmh(avg) - kmh) < 0.05;
    const err = saveSpeed(mp.target, byGps ? { mps: avg, source: "gps", runs: gps.runs.slice() }
      : { mps: C.kmhToMps(kmh), source: "manual" });
    if (err) { showMsg($("mp-msg"), err, "error"); return; }
    if (gps.watchId !== null) stopGpsWatch();
    showMsg($("mp-msg"), `저장했어요: ${kmh.toFixed(1)} km/h`, "ok");
    closeSheetSoon();
  });

  /** GPS 를 쓸 수 없는 이유 (쓸 수 있으면 "") */
  function gpsUnavailable() {
    if (!("geolocation" in navigator)) return "이 브라우저는 GPS를 지원하지 않아요.";
    if (!window.isSecureContext) return "GPS는 https 주소에서만 동작해요.";
    return "";
  }

  // ── GPS 속도 측정 (약 1분 걷기, 2~3회 평균) ──
  const gps = { watchId: null, timerId: null, startTime: null, lastPoint: null, distance: 0, runs: [] };

  function renderGpsList() {
    $("gps-list").innerHTML = gps.runs
      .map((mps, i) => `<li>${i + 1}회차: <b>${kmh1(mps)} km/h</b></li>`).join("");
    const n = gps.runs.length;
    // 2번 이상 재면 평균을 입력칸에 넣음 → "저장"
    $("btn-gps-reset").hidden = n === 0;
    $("btn-gps-start").disabled = n >= GPS_MAX_RUNS;
    $("btn-gps-start").textContent = n >= GPS_MAX_RUNS ? "3회 측정 완료"
      : n === 0 ? "측정 시작" : `${n + 1}회차 측정 시작`;
  }

  function onMeasurePosition(pos) {
    const { latitude, longitude, accuracy } = pos.coords;
    $("gps-acc").textContent = `±${Math.round(accuracy)} m`;
    if (accuracy > GPS_MAX_ACCURACY_M) return;
    const p = { lat: latitude, lon: longitude, t: pos.timestamp };
    if (!gps.lastPoint) { gps.lastPoint = p; gps.startTime = Date.now(); return; }
    const step = C.haversineMeters(gps.lastPoint.lat, gps.lastPoint.lon, p.lat, p.lon);
    if (step >= GPS_MIN_STEP_M) { gps.distance += step; gps.lastPoint = p; }
  }
  function tickMeasure() {
    const sec = gps.startTime ? (Date.now() - gps.startTime) / 1000 : 0;
    $("gps-time").textContent = gps.startTime ? C.formatDuration(sec) : "위치 찾는 중";
    $("gps-dist").textContent = `${Math.round(gps.distance)} m`;
  }

  $("btn-gps-start").addEventListener("click", () => {
    const why = gpsUnavailable();
    if (why) {
      showMsg($("mp-msg"), "geolocation" in navigator ? why : `${why} 숫자로 입력해 주세요.`, "error");
      return;
    }
    Object.assign(gps, { startTime: null, lastPoint: null, distance: 0 });
    showMsg($("mp-msg"), mp.target === "fast" ? "뛰지 말고 빠르게 걸어 주세요." : "평소처럼 걸어 주세요.", "warn");
    $("gps-live").hidden = false;
    $("btn-gps-start").hidden = true;
    $("btn-gps-stop").hidden = false;
    tickMeasure();
    gps.watchId = navigator.geolocation.watchPosition(onMeasurePosition, (err) => {
      stopGpsWatch();
      const why = err.code === 1 ? "위치 권한이 거부되었어요." : "위치를 가져오지 못했어요.";
      showMsg($("mp-msg"), `${why} 숫자로 입력하거나 다시 시도해 주세요.`, "error");
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    gps.timerId = setInterval(tickMeasure, 1000);
  });

  function stopGpsWatch() {
    if (gps.watchId !== null) navigator.geolocation.clearWatch(gps.watchId);
    clearInterval(gps.timerId);
    gps.watchId = null;
    $("btn-gps-start").hidden = false;
    $("btn-gps-stop").hidden = true;
  }

  $("btn-gps-stop").addEventListener("click", () => {
    stopGpsWatch();
    const sec = gps.startTime ? (Date.now() - gps.startTime) / 1000 : 0;
    if (sec < GPS_MIN_SEC || gps.distance < GPS_MIN_DIST_M) {
      showMsg($("mp-msg"),
        `측정이 너무 짧거나 위치가 잘 안 잡혔어요 (${C.formatDuration(sec)}, ${Math.round(gps.distance)} m). 약 1분 걸어 주세요.`,
        "error");
      return;
    }
    const mps = gps.distance / sec;
    const kmh = C.mpsToKmh(mps);
    const lim = CFG.speedLimitsKmh;
    if (kmh < lim.min || kmh > lim.max) {
      showMsg($("mp-msg"),
        `측정값 ${kmh.toFixed(1)} km/h 는 허용 범위(${lim.min}~${lim.max})를 벗어났어요. 다시 측정해 주세요.`, "error");
      return;
    }
    gps.runs.push(mps);
    showMsg($("mp-msg"), `${gps.runs.length}회차: ${Math.round(gps.distance)} m / ${C.formatDuration(sec)} = ${kmh.toFixed(1)} km/h`, "ok");
    if (gps.runs.length >= 2) $("manual-kmh").value = kmh1(C.averageSpeed(gps.runs));
    renderGpsList();
  });

  $("btn-gps-reset").addEventListener("click", () => {
    gps.runs = [];
    showMsg($("mp-msg"), "", "");
    renderGpsList();
  });

  // ───────────────────────── GPS (걷는 중) ─────────────────────────
  function startPositionWatch() {
    const why = gpsUnavailable();
    if (why) { S.gpsError = why; return; }
    navigator.geolocation.watchPosition(onPosition, (err) => {
      S.gpsError = err.code === 1 ? "위치 권한이 꺼져 있어요. 설정 거리로 계산해요." : "위치를 찾는 중이에요.";
    }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
  }

  function onPosition(p) {
    const { latitude: lat, longitude: lon, accuracy: acc } = p.coords;
    S.pos = { lat, lon, acc, t: Date.now() };
    S.gpsError = "";
    A.drawMe(lat, lon, acc);
    // 제자리 판단용 위치 기록 (메모리에만, 5분치)
    if (acc <= 100) {
      S.samples.push({ t: S.pos.t, lat, lon });
      S.samples = C.pruneSamples(S.samples, S.pos.t, CFG.IDLE_WINDOW_MS);
    }
    if (acc > GPS_MAX_ACCURACY_M) return;
    // 교회 30m 안 → 도착 (안내 모드 자동 종료)
    if (S.phase === "guide" && C.isArrived(S.pos, CFG.church, CFG.ARRIVE_RADIUS_M)) { arrive(); return; }
    // 횡단보도를 건넜는지 확인 (아직 유효한 경로의 "다음 횡단보도"일 때만 인정)
    const nextKeys = new Set();
    for (const r of ROUTES) {
      const rem = C.remainingRoute(r, S.passed, null, CFG.church);
      if (!rem.invalid && rem.next) nextKeys.add(rem.next.key);
    }
    for (const key of CW_KEYS) {
      const cw = CFG.crosswalks[key];
      const t = C.updateCrossingTrack(S.tracks[key] || {}, cw, S.pos);
      S.tracks[key] = t;
      if (t.crossed && nextKeys.has(key) && !S.passed.includes(key)) {
        S.passed.push(key);
        S.guide = null;
      }
    }
  }
  /** 위치 정확도 기준: 경로 카드 화면 60m, 안내 모드 100m */
  const posAccLimit = () => (S.phase === "guide" ? CFG.GPS_GUIDE_ACCURACY_M || 100 : GPS_USE_ACCURACY_M);
  /** 계산에 쓸 수 있는 GPS 위치 (정확도 기준 이내, 30초 이내) */
  function usablePos() {
    const p = S.pos;
    return p && p.acc <= posAccLimit() && Date.now() - p.t < GPS_STALE_MS ? p : null;
  }
  /**
   * 계산·지도에 쓰는 위치: 안내 모드에서만 GPS (안내 시작 전에는 null = 집에서 출발로 계산, GPS 는 지도에 점만)
   * 안내 중 GPS 를 잃으면 마지막 위치로 계산을 유지 (S.gpsLost → "위치 찾는 중" 작게)
   */
  function calcPos() {
    if (S.phase !== "guide") { S.gpsLost = false; return null; }
    const p = usablePos();
    if (p) { S.guideLastPos = p; S.gpsLost = false; return p; }
    S.gpsLost = !!S.guideLastPos;
    return S.guideLastPos || null;
  }
  /**
   * 설정 "내 위치": GPS 정확도 · 가장 가까운 경로 선까지 거리 + 안내를 시작할 수 있는지 한 줄
   * (안내 시작 전 계산은 늘 집에서 출발이라 GPS 는 안내시작 때만 씀)
   */
  function renderGpsInfo() {
    const b = guideCheck();
    setText($("v-gps"), b.reason === "none" ? "GPS 정확도 - · 경로까지 -"
      : `GPS 정확도 ${b.acc}m · 경로까지 ${Number.isFinite(b.distM) ? b.distM + "m" : "-"}`);
    setText($("v-gps-why"), {
      none: S.gpsError ? "위치 권한 없음" : "위치를 찾는 중이에요",
      accuracy: `정확도 ${CFG.GPS_GUIDE_ACCURACY_M || 100}m 초과 · 위치를 찾는 중`,
      stale: "새 위치 없음 · 위치를 찾는 중",
      outside: "집과 교회 사이 아님",
      ok: "안내 시작 가능",
    }[b.reason]);
  }
  /** 이 위치를 경로 계산에 쓰는지: 안내 중(calcPos 가 위치를 줄 때)이면 늘 내 위치 기준 */
  const nearRoute = (path, pos) => !!pos;
  /** 안내를 시작해도 되는지 (GPS 정확도 100m 이내 + 집과 교회 사이) */
  function guideCheck() {
    return C.guideStartCheck(S.pos, Date.now(), loadHome(), ROUTES.map(fullLine), {
      accM: CFG.GPS_GUIDE_ACCURACY_M || 100, staleMs: GPS_STALE_MS,
      homeRadiusM: CFG.GUIDE_HOME_RADIUS_M || 200, corridorM: CFG.GUIDE_CORRIDOR_M || 150 });
  }
  /** "지금 경로에서 1.2km" */
  const kmText = (m) => `${(Math.max(0, m) / 1000).toFixed(1)}km`;

  $("btn-reset-progress").addEventListener("click", () => {
    S.passed = [];
    S.tracks = {};
    S.guide = null;
    S.best = { id: null, since: 0 };
    renderSettings();
  });

  // ───────────────────────── 경로 선택 ─────────────────────────
  /** 경로 선택 (카드·선·말풍선을 누름). 지도를 그 경로에 맞춤 */
  function selectRoute(id, byUser) {
    if (byUser) S.sel.manualId = id;
    S.sel.fittedId = id;
    A.fitRoute(id);
    tick();
  }
  /** 경로 보기: 선택한 경로 전체로 지도 맞춤 */
  function fitSelected() { if (S.sel.fittedId) A.fitRoute(S.sel.fittedId); }

  // ───────────────────────── 계산 + 그리기 (1초마다) ─────────────────────────
  function computeAll(nowSod, M, sp) {
    const pos = calcPos();
    const opts = { marginSec: CFG.SAFETY_MARGIN_SEC, modelFor: M.modelFor };
    return C.sortResults(ROUTES.map((route) => {
      // 안내 시작 전: 집에서 출발(config 거리) / 안내 중: 내 위치 → 다음 횡단보도 (GPS 직선거리 × 1.2)
      const near = nearRoute(route.path, pos);
      const rem = C.remainingRoute(route, S.passed, near ? pos : null, CFG.church, CFG.GPS_DISTANCE_FACTOR);
      if (rem.invalid) {
        return { route, ok: false, invalid: true, error: "이미 다른 횡단보도를 건너서 이 경로는 쓸 수 없어요." };
      }
      // 집 출발 기준: 첫 걷기 구간 = 고른 골목길 + 시작점 → 첫 횡단보도 (config 손입력 거리 대신)
      const base = near ? rem.route : C.withHomeLeg(rem.route, homeLegM(route), CFG.crosswalks);
      const r = C.computeRoute(base, sp.normal.mps, nowSod, opts);
      r.rem = rem;
      r.homeBased = !near;
      return r;
    }));
  }

  /** 추천 경로 고르기 — 너무 자주 바뀌지 않게, 5초 넘게 빨라지고 8초 지났을 때만 바꿈
   *  (results 는 최악 대기 기준으로 정렬돼 있음: 정보 없는 횡단보도가 있어도 그래도 가장 빠를 때만 추천) */
  function pickBest(results, nowMs) {
    const ok = results.filter((r) => r.ok);
    if (!ok.length) return null;
    const top = ok[0];
    const cur = ok.find((r) => r.route.id === S.best.id);
    if (!cur || (top !== cur && C.compareSodOf(top) < C.compareSodOf(cur) - 5 && nowMs - S.best.since >= CFG.GUIDE_HOLD_MS)) {
      if (!cur || S.best.id !== top.route.id) S.best = { id: top.route.id, since: nowMs };
      return top;
    }
    return cur;
  }

  /** 지금 해야 할 안내 (빨리 / 천천히 / 그대로) — 선택한 경로 기준 */
  function guidanceFor(route, nowSod, M, sp) {
    const rem = route.rem;
    const next = route.steps.find((s) => s.type === "crosswalk");
    const D = rem.distanceToNext;
    if (!next) {
      return { kind: "done", tone: "gray", text: "평소처럼 걸어가세요",
        sub: D != null ? `도착까지 ${Math.round(D)} m` : "" };
    }
    if (D == null) {
      return { kind: "nogps", tone: "gray", text: "평소 속도로 출발하세요",
        sub: S.gpsError ? "위치 권한 없음" : "위치 찾는 중" };
    }
    const sub = `${next.short} · ${Math.round(D)} m`;
    if (D > loadGuideM()) return { kind: "far", tone: "gray", text: "평소처럼 걸어가세요", sub };
    const g = C.speedGuidance({
      model: M.modelFor(next.crosswalkId, next.direction), nowSod, distance_m: D, length_m: next.length,
      normalMps: sp.normal.mps, fastMps: sp.fast ? sp.fast.mps : null,
      marginSec: CFG.SAFETY_MARGIN_SEC,
    });
    g.sub = sub;
    return g;
  }

  function tick() {
    updateQuotaUi();
    if (!$("screen-settings").hidden) renderGpsInfo();
    if (!S.table || $("screen-main").hidden || (S.phase !== "results" && S.phase !== "guide")) return;
    const { nowMs, nowSod } = clockNow();
    const M = A.signalModels(nowMs, nowSod);

    const sp = loadSpeeds();
    if (!sp.normal) {
      S.poll.ids = [];
      updateBadge(A.updateMarkers(nowSod, M, new Set()));
      showMsg($("sheet-msg"), "평소 속도 설정 필요 · 설정", "warn");
      setHtml($("cards"), "");
      return;
    }

    const results = computeAll(nowSod, M, sp);
    // 경로 카드 화면: 붙잡아 두기 없이 늘 가장 빠른 경로 / 안내 모드: 5초·8초 붙잡아 두기
    let best;
    if (S.phase === "guide") {
      best = pickBest(results, nowMs);
      S.allNoinfo = false;
    } else {
      const d = C.pickDeparture(results);
      best = d.best;
      S.allNoinfo = d.allNoinfo;
      if (best) S.best = { id: best.route.id, since: nowMs };
    }
    const bestId = best ? best.route.id : null;
    const selId = C.chooseSelected(results, bestId, S.sel.manualId);
    const sel = results.find((r) => r.ok && r.route.id === selId) || null;
    S.lastSel = sel;
    S.results = results;
    // 안내 중 집 출발 기준 → 내 위치 기준으로 바뀌는 순간(GPS 잡힘·1.5km 안으로 들어옴): 지도를 내 위치로 한 번 맞춤
    if (S.phase === "guide" && sel) {
      const basis = sel.homeBased ? "home" : "gps";
      const p = calcPos();
      if (S.guideBasis === "home" && basis === "gps") {
        S.guide = null; // 붙잡아 둔 "위치 찾는 중" 안내를 바로 내 위치 안내로
        if (p && S.map) S.map.setView([p.lat, p.lon], 18);
      }
      S.guideBasis = basis;
    }
    // 안내 모드에서만: 다음 횡단보도 교차로 하나를 10초(검증되면 60초)마다
    S.poll.ids = S.phase === "guide" ? C.signalIdsToPoll(results, sel, true) : [];
    A.maybePoll();
    const routeKeys = new Set(sel ? sel.steps.filter((s) => s.type === "crosswalk").map((s) => s.key) : []);
    updateBadge(A.updateMarkers(nowSod, M, routeKeys));
    A.drawRoutes(results, bestId, selId);
    renderSheet(results, best, selId);
    renderGuide(sel, nowSod, nowMs, M, sp);
    if (selId && S.sel.fittedId === null) { S.sel.fittedId = selId; A.fitRoute(selId); } // 처음 한 번 맞춤
  }

  /** 왼쪽 위 작은 표시 하나: 실시간 / 이어서 / 예상 */
  function updateBadge(counts) {
    const live = counts.live || counts.chain;
    setHtml($("live-badge"), `<i class="dot ${live ? "green" : "gray"}"></i><span>${counts.live ? "실시간" : counts.chain ? "이어서" : "예상"}</span>`);
  }

  /** 한 줄 알림 (비밀 코드·연결 문제만, 짧게) */
  function sheetNotice() {
    if (CFG.DISTANCES_ARE_EXAMPLES) return ["warn", "거리가 예시 값이에요"];
    const st = S.api.status;
    if (st === "nocode") return ["warn", "비밀 코드 필요 · 설정"];
    if (st === "unauthorized") return ["error", "비밀 코드 확인 · 설정"];
    if (S.phase === "guide" && !S.poll.quotaBlocked && !S.poll.idle && st === "error") return ["warn", "실시간 연결 안 됨 · 예상값"];
    if (S.phase === "guide" && !S.poll.quotaBlocked && !S.poll.idle && st === "stale") return ["warn", "실시간 값이 5분 넘게 오래됨 · 예상값"];
    return null;
  }

  /** 아래 경로 카드: 추천이 맨 앞, 누르면 선택 */
  function renderSheet(results, best, selId) {
    // 안내시작을 못 했을 때의 알림은 5초 동안 먼저 보여 줌
    const blocked = S.guideBlock && Date.now() < S.guideBlock.until ? ["warn", S.guideBlock.text] : null;
    const n = blocked || sheetNotice();
    if (n) showMsg($("sheet-msg"), n[1], n[0]); else showMsg($("sheet-msg"), "", "");
    setText($("sheet-info"), S.allNoinfo ? "신호 정보가 부족해요 · 걸으면서 실시간으로 안내해요" : "");
    $("live-fail").hidden = !(S.liveFailed && S.phase === "results");
    const list = C.cardOrder(results, best ? best.route.id : null);
    if (!list.length) {
      setHtml($("cards"), '<div class="rcard failed">경로 없음</div>');
      return;
    }
    setHtml($("cards"), list.map((r) => {
      if (!r.ok) {
        return `<button class="rcard failed" data-route="${esc(r.route.id)}" disabled>
          <div class="rc-label">${esc(r.route.name)}</div><div class="rc-meta">계산할 수 없어요</div></button>`;
      }
      const isBest = !!best && r.route.id === best.route.id;
      const s = C.routeSummary(r, isBest);
      const tags = (s.unknownTime ? '<span class="tag">신호 시간 모름</span>' : s.noinfo ? '<span class="tag">정보 없음 포함</span>' : "") +
        (s.estimate ? '<span class="tag">추정 포함</span>' : "");
      return `<button class="rcard${r.route.id === selId ? " sel" : ""}" data-route="${esc(r.route.id)}" role="option" aria-selected="${r.route.id === selId}">
        <div class="rc-label${isBest ? " best" : ""}">${esc(s.title)}</div>
        <div class="rc-time">${A.ICON_WALKER}<b>${s.minutes}</b><span>분</span></div>
        <div class="rc-meta">${esc(s.metaText)}</div>
        <div class="rc-tags">${tags}</div>
      </button>`;
    }).join(""));
    $("btn-guide-start").disabled = !results.some((r) => r.ok && r.route.id === selId);
    // 선택한 경로의 카드가 보이게 옆으로 넘김 (지도에서 골랐거나, 카드 순서가 바뀌었을 때)
    const idx = list.findIndex((r) => r.route.id === selId);
    const shown = `${selId}@${idx}`;
    if (shown !== S.sel.shownCardId) {
      S.sel.shownCardId = shown;
      const c = $("cards").querySelector(`.rcard[data-route="${selId}"]`);
      if (c) $("cards").scrollTo({ left: c.offsetLeft - 16, behavior: "smooth" });
    }
  }
  $("cards").addEventListener("click", (e) => {
    const b = e.target.closest("[data-route]");
    if (b && !b.disabled) selectRoute(b.dataset.route, true);
  });

  // ───────────────────────── 안내 모드 ─────────────────────────
  // ── 지도만 크게 보기 (경로 카드 화면에서 지도 빈 곳을 한 번 누르면 토글, 안내 모드에서는 끔) ──
  function setMapOnly(on) {
    S.mapOnly = !!on && S.phase === "results";
    $("screen-main").classList.toggle("map-only", S.mapOnly);
  }
  A.onMapTap = () => {
    if (S.phase !== "results" || $("screen-main").hidden) return;
    setMapOnly(!S.mapOnly);
  };

  function setMode(mode) {
    S.mode = mode;
    setMapOnly(false);
    S.phase = mode === "guide" ? "guide" : "results";
    S.voice.lastKind = null;
    if (mode === "guide") keepAwake(); else releaseAwake();
    const guide = mode === "guide";
    $("sheet").hidden = guide;
    $("guide-panel").hidden = !guide;
    $("guide-bottom").hidden = !guide;
    S.guide = null;
    S.guideKey = "";
    S.guideLastPos = null;
    S.guideBasis = null;
    tick();
    const p = calcPos();
    if (guide && p && S.map && !(S.lastSel && S.lastSel.homeBased)) S.map.setView([p.lat, p.lon], 18);
    else setTimeout(fitSelected, 50);
  }
  $("btn-guide-start").addEventListener("click", () => {
    // 안내는 집과 교회 "사이"에서만 시작 (GPS 정확도 100m 이내 + 집 200m 안 또는 경로 전체 선 150m 안)
    const chk = guideCheck();
    if (!chk.ok) {
      S.guideBlock = { until: Date.now() + 5000, text: chk.reason === "outside"
        ? `집과 교회 사이에서 안내를 시작할 수 있어요 · 지금 경로에서 ${kmText(chk.distM)}` : "위치를 찾는 중이에요" };
      tick();
      return;
    }
    S.guideBlock = null;
    // 안내 중에는 지금 선택한 경로로 고정
    const cur = document.querySelector(".rcard.sel");
    // 안내할 경로로 고정하고, 지도도 그 경로로 맞춤 (카드 화면에서 추천이 바뀌었으면 처음 맞춘 경로와 다를 수 있음)
    if (cur) { S.sel.manualId = cur.dataset.route; S.sel.fittedId = cur.dataset.route; }
    setMode("guide");
  });
  /** 안내 종료(또는 도착): 실시간 요청을 멈추고 첫 화면으로 */
  function endTrip() {
    setMapOnly(false);
    releaseAwake();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    S.mode = "browse";
    S.phase = "cover";
    S.guideLastPos = null;
    S.guideBasis = null;
    S.gpsLost = false;
    S.poll.ids = [];
    S.poll.nextDue = {};
    S.liveFailed = false;
    $("sheet").hidden = false;
    $("guide-panel").hidden = true;
    $("guide-bottom").hidden = true;
    show("cover");
  }
  $("btn-guide-stop").addEventListener("click", endTrip);

  /** 교회 30m 안에 들어옴: "도착했어요 · ○분 ○초 걸림" 잠깐 → 첫 화면 */
  function arrive() {
    if (S.phase !== "guide") return;
    S.phase = "arrived";
    S.poll.ids = [];
    const sec = Math.max(0, Math.round((Date.now() - (S.departAt || Date.now())) / 1000));
    const text = `도착했어요 · ${Math.floor(sec / 60)}분 ${sec % 60}초 걸림`;
    $("arrive-toast").textContent = text;
    $("arrive-toast").hidden = false;
    speak("도착했어요");
    vibrate([180]);
    setTimeout(() => { $("arrive-toast").hidden = true; endTrip(); }, 3500);
  }

  // ── 음성·진동 (안내가 바뀔 때만) ──
  function speak(text) {
    if (!text || !voiceOn() || !("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "ko-KR";
      window.speechSynthesis.speak(u);
    } catch { /* 음성 없음 */ }
  }
  function vibrate(pattern) {
    try { if (pattern && navigator.vibrate) navigator.vibrate(pattern); } catch { /* 진동 없음 */ }
  }
  const SPEAKER_SVG = (on) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#4E5968" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/>${on
    ? '<path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>' : '<path d="M16 9.5l5 5M21 9.5l-5 5"/>'}</svg>`;
  function renderVoiceBtn() {
    const on = voiceOn();
    setHtml($("btn-voice"), SPEAKER_SVG(on));
    $("btn-voice").setAttribute("aria-pressed", String(on));
    $("btn-voice").setAttribute("aria-label", on ? "음성 안내 끄기" : "음성 안내 켜기");
  }
  $("btn-voice").addEventListener("click", () => {
    localStorage.setItem(KEYS.voice, voiceOn() ? "0" : "1");
    if (!voiceOn() && "speechSynthesis" in window) window.speechSynthesis.cancel();
    renderVoiceBtn();
  });

  // ── 화면 켜 두기 (Wake Lock, 안 되면 "화면을 켜 두세요") ──
  async function keepAwake() {
    if (!("wakeLock" in navigator)) { $("gp-awake").hidden = false; return; }
    try {
      S.wakeLock = await navigator.wakeLock.request("screen");
      $("gp-awake").hidden = true;
    } catch {
      S.wakeLock = null;
      $("gp-awake").hidden = false;
    }
  }
  function releaseAwake() {
    if (S.wakeLock) { S.wakeLock.release().catch(() => {}); S.wakeLock = null; }
  }

  // ── 다시 계산: 실시간 한 번 더 (경로 카드 화면) ──
  $("btn-recalc").addEventListener("click", async () => {
    if (S.phase !== "results") return;
    $("btn-recalc").disabled = true;
    setText($("btn-recalc"), "확인 중…");
    const ok = await A.departCall();
    S.liveFailed = !ok;
    $("btn-recalc").disabled = false;
    setText($("btn-recalc"), "다시 계산");
    tick();
  });
  // 경로 보기 (아래 버튼 줄, 오른쪽 동그란 버튼 같음)
  $("btn-route-view").addEventListener("click", fitSelected);
  $("btn-fit").addEventListener("click", fitSelected);

  /** 안내 모드 화면: 큰 안내 문구(빨리 = 빨강, 천천히 = 파랑, 그대로 = 진한 글씨) + 신호 알약 크게 */
  function renderGuide(sel, nowSod, nowMs, M, sp) {
    if (S.mode !== "guide") return;
    if (!sel) {
      $("gp-text").className = "gp-text";
      setText($("gp-text"), "경로 없음");
      setHtml($("gp-signal"), "");
      setHtml($("gp-sub"), "");
      return;
    }
    const next = sel.steps.find((s) => s.type === "crosswalk");
    const gKey = sel.route.id + ":" + (next ? next.key : "end");
    if (gKey !== S.guideKey) { S.guide = null; S.guideKey = gKey; }
    const fresh = guidanceFor(sel, nowSod, M, sp);
    S.guide = C.stabilizeGuidance(S.guide, fresh, nowMs, { holdMs: CFG.GUIDE_HOLD_MS });
    const g = S.guide.shown;
    // 큰 안내 문구는 깜빡이지 않게 붙잡아 두지만, 아래 "다음 횡단보도 · ○○ m" 는 걷는 동안 매초 내 위치로
    const sub = fresh.kind !== "nogps" && fresh.sub ? fresh.sub : g.sub;
    // 안내가 바뀌었을 때만 말하고 진동 (빨리 = 두 번)
    const cue = C.voiceCue(S.voice.lastKind, g);
    if (cue) {
      S.voice.lastKind = cue.kind;
      if (cue.text) { speak(cue.text); vibrate(cue.vibrate); }
    }
    $("gp-text").className = "gp-text " + (g.kind === "faster" ? "faster" : g.kind === "slower" ? "slower" : "");
    setText($("gp-text"), g.text);
    setHtml($("gp-signal"), next ? A.pillHtml(A.signalNow(CFG.crosswalks[next.key], nowSod, M), "pill big", "span") : "");
    // GPS 를 잃으면 마지막 계산 유지 + "위치 찾는 중" 작게
    const lost = S.gpsLost && g.kind !== "nogps" ? '<small class="gp-lost">위치 찾는 중</small>' : "";
    setHtml($("gp-sub"), sub || lost ? `${A.ICON_WALKER}<span>${esc(sub || "")}</span>${lost}` : "");
  }

  $("btn-locate").addEventListener("click", () => {
    const p = usablePos() || S.pos;
    if (p && S.map) { S.map.setView([p.lat, p.lon], 18); return; }
    showMsg($("sheet-msg"), S.gpsError ? "위치 권한 없음" : "위치 찾는 중", "warn");
  });

  // map.js · poll.js 에서 쓰는 것
  Object.assign(A, {
    C, CFG, S, $, esc, showMsg, ROUTES, CW_KEYS,
    loadCode, loadHome, homeLeg, clockNow, usablePos, calcPos, nearRoute, selectRoute, retryHomeLegsOnOpen,
  });

  /**
   * 설정 → 정보 → 골목길 비교: 시작점마다 후보 전부((가) 집 → 시작점, (나) 북쪽 인도 점마다) 거리·걷기·대기·합계 표 + 고른 길 + config 첫 구간 거리와 차이
   * (집 좌표는 화면에 보이지 않음)
   */
  function renderLegsDetail() {
    const st = S.legs && C.sameHome(S.legs.home, loadHome()) ? S.legs : null;
    const starts = [...new Map(routeStarts().map((x) => [x.name, x])).values()];
    const items = st ? starts.map((x) => [x, st.legs[x.name]]).filter(([, e]) => e && e.cmp && Array.isArray(e.cmp.cands) && e.cmp.v === C.LEG_CMP_VERSION) : [];
    setText($("v-legs"), !loadHome() ? "없음" : items.length ? `${items.length}곳 비교` : "받는 중 · 없음");
    if (!items.length) { setHtml($("legs-detail"), '<p class="ss-text">없음</p>'); return; }
    const dur = (sec) => (Number.isFinite(sec) ? C.formatDuration(sec) : "-");
    const tags = (r) => [
      r.signals ? `신호 횡단보도 ${r.signals}` : "",
      r.noData ? `신호 정보 없는 횡단보도 ${r.noData}` : "",
      r.plain ? `신호등 없는 횡단보도 ${r.plain}` : "",
    ].filter(Boolean).map((t) => `<small class="legs-tag">${esc(t)}</small>`).join("");
    const row = (label, r, on) => !r.failed
      ? `<tr class="${on ? "on" : ""}"><td>${esc(label)}${tags(r)}</td><td>${r.distM} m</td><td>${dur(r.walkSec)}</td><td>${r.overshootM ? `${r.overshootM} m` : "-"}</td></tr>`
      : `<tr class="none"><td>${esc(label)}</td><td colspan="3">받지 못함</td></tr>`;
    const label = (x, via) => (via === x.name ? `(가) 집 → ${via}` : `(나) ${via} 거쳐 인도 따라`);
    const first = items[0][1].cmp;
    const html = items.map(([x, e]) => {
      const c = e.cmp, routes = ROUTES.filter((r) => r.pathNames && r.pathNames[0] === x.name);
      const pick = c.cands.find((r) => r.via === c.chosen && !r.failed) || null;
      const diffs = pick ? routes.map((r) => [r, C.configLegDiff(r, pick.distM, CFG.crosswalks)]).filter(([, d]) => d) : [];
      return `<section class="legs-st"><h4>${esc(x.name)} 시작 · ${esc(routes.map((r) => r.name.replace("경로 ", "")).join("·"))}</h4>` +
        '<table class="legs-table"><thead><tr><th></th><th>거리</th><th>시간</th><th>지나침</th></tr></thead><tbody>' +
        c.cands.map((r) => row(label(x, r.via), r, r.via === c.chosen)).join("") +
        "</tbody></table>" +
        `<p class="legs-pick">${pick ? `고른 길: ${esc(label(x, pick.via))}` : "후보 모두 받지 못함 · 직선 점선"}</p>` +
        diffs.map(([r, d]) => `<p class="legs-cfg${d.big ? " big" : ""}">${esc(r.name)} config 첫 구간 ${d.cfgM} m · 골목길 기준 ${d.mineM} m ` +
          `(${d.diffM >= 0 ? "+" : ""}${d.diffM} m)${d.big ? " · 차이 큼" : ""}</p>`).join("") +
        "</section>";
    }).join("");
    const when = Number.isFinite(first.calcAt) ? C.formatHM(C.kstSecondsOfDay(new Date(first.calcAt))) : "-";
    const spd = `${C.mpsToKmh(first.speedMps).toFixed(1)}km/h${first.speedSaved ? "" : "(기본값)"}`;
    setHtml($("legs-detail"), html + `<p class="ss-note">시간 = 걷는 시간만 (신호 대기 뺌) · 지나침(시작점을 지나쳐 되돌아오는 거리)은 거리에 포함 · ` +
      `${LEG_CLOSE_SEC}초 안 차이면 강서로에 더 북쪽에서 나오는 길 · 계산 ${when} · 평소 속도 ${spd} · 집 출발 카드 시간은 고른 길 기준</p>`);
  }

  // ───────────────────────── 시작 (map.js · poll.js 를 다 읽은 뒤) ─────────────────────────
  document.addEventListener("DOMContentLoaded", () => {
    // 걸은 길 기록 기능은 없어짐 → 예전에 저장한 값 지우기
    localStorage.removeItem("greenwalk.walkRecord");
    localStorage.removeItem("greenwalk.recordOn");
    A.mapReady = A.initMap();
    startPositionWatch();
    renderVoiceBtn();
    // 골목길: 저장된 것을 읽고, 없거나 실패한 시작점이 있으면 조용히 다시 받기 (하루 3번까지)
    // 앱을 열면 첫 화면 (실시간 호출 0회). 신호표만 미리 읽어 둠 (골목길 비교에도 씀)
    A.tableReady = A.loadSignalTable();
    S.legs = loadLegs();
    retryHomeLegsOnOpen();
    show("cover");

    // 1초마다 화면 갱신. 실시간 요청은 안내 모드에서만 tick 안의 maybePoll 이 함
    setInterval(tick, 1000);
    // 화면이 다시 켜져도 자동으로 다 부르지 않음. 안내 중이면 다음 교차로만(maybePoll 이 nextDue 로 판단), Wake Lock 다시
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      if (S.phase === "guide") { S.wakeLock = null; keepAwake(); }
      tick();
    });
  });
})();
