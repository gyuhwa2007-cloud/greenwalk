/*
 * 이 파일이 하는 일: 화면 — 설정(속도 2개·비밀 코드·안내 거리), 아래 경로 카드, 안내 모드, 1초마다 계산·그리기, 앱 시작
 *  - 공통 상태(S)와 화면 도우미를 window.GreenWalkApp 에 두고 map.js(지도) · poll.js(실시간 요청)와 함께 씀
 *  - GPS 위치·건넌 횡단보도는 메모리에만 두고 저장하지 않음(집 좌표를 남기지 않음). "뛰세요" 안내는 없음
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
  };
  const GPS_MAX_ACCURACY_M = 30;   // 측정·건넘 판단에 쓰는 최소 정확도
  const GPS_USE_ACCURACY_M = 60;   // 남은 거리 계산에 쓰는 최소 정확도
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
    clockOffsetMs: 0,
    api: { status: "idle", badCode: null },
    // nextDue: 교차로별 다음 확인 시각, bootstrap: 앱을 열 때 경로의 모든 교차로를 한 번 부르기
    poll: { ids: [], nextDue: {}, inflight: false, idle: false, quotaBlocked: false, bootstrap: true },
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
  function sourceText(sp) {
    if (!sp) return "";
    if (sp.source === "gps") return `GPS 측정값 (${sp.runs ? sp.runs.length : "?"}회 평균)`;
    return "직접 입력값";
  }
  const kmhText = (sp) => (sp ? `${kmh1(sp.mps)} km/h` : "미설정");

  // ───────────────────────── 화면 전환 ─────────────────────────
  function show(screen) {
    $("screen-main").hidden = screen !== "main";
    $("screen-settings").hidden = screen !== "settings";
    if (screen === "settings") renderSettings();
    if (screen === "main") {
      closePanel();
      setTimeout(() => {
        if (!S.map) return;
        S.map.invalidateSize();
        fitSelected();
      }, 50);
      tick();
    }
    window.scrollTo(0, 0);
  }
  $("btn-settings").addEventListener("click", () => show("settings"));
  $("btn-back").addEventListener("click", () => show("main"));
  $("btn-settings-done").addEventListener("click", () => {
    if (!loadSpeeds().normal) {
      showMsg($("guide-msg"), "평소 속도를 먼저 설정해 주세요.", "error");
      return;
    }
    show("main");
  });

  // ───────────────────────── 설정 화면 ─────────────────────────
  function renderSettings() {
    const sp = loadSpeeds();
    $("settings-welcome").hidden = !!(loadCode() && sp.normal);
    $("sp-normal").textContent = kmhText(sp.normal);
    $("sp-normal-src").textContent = sourceText(sp.normal);
    $("sp-fast").textContent = kmhText(sp.fast);
    $("sp-fast-src").textContent = sp.fast ? sourceText(sp.fast) : "설정하면 ‘조금 빨리’ 안내를 해요";
    $("code-input").value = "";
    $("code-input").placeholder = loadCode() ? "저장됨 · 바꾸려면 새로 입력" : "비밀 코드";
    $("guide-m").value = loadGuideM();
    $("passed-list").textContent = S.passed.length
      ? S.passed.map((k) => CFG.crosswalks[k].short).join(", ") : "없음";
    updateQuotaUi();
  }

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
      else if (S.api.status === "ok") showMsg($("code-msg"), "확인했어요. 실시간 신호를 받고 있어요.", "ok");
      else showMsg($("code-msg"), "저장했어요. (지금은 실시간 서버에 연결되지 않아 예상값을 써요)", "warn");
    });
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
  });

  // ── 속도 측정 / 입력 패널 ──
  const mp = { target: "normal", mode: "gps" };
  const targetName = (t) => (t === "fast" ? "빠른 걸음 속도" : "평소 속도");

  document.querySelectorAll("[data-measure]").forEach((b) => {
    b.addEventListener("click", () => openPanel(b.dataset.measure, b.dataset.mode));
  });

  function openPanel(target, mode) {
    if (gps.watchId !== null) stopGpsWatch();
    mp.target = target;
    mp.mode = mode;
    gps.runs = [];
    $("measure-panel").hidden = false;
    $("mp-title").textContent = `${targetName(target)} · ${mode === "gps" ? "GPS로 측정" : "직접 입력"}`;
    $("mp-fast-note").hidden = target !== "fast";
    $("mp-gps").hidden = mode !== "gps";
    $("mp-manual").hidden = mode !== "manual";
    $("gps-live").hidden = true;
    $("manual-kmh").value = "";
    $("manual-hint").textContent = target === "fast"
      ? "뛰지 않고 빠르게 걷는 속도예요. 평소 속도보다 커야 해요."
      : "보통 걸음은 약 4~5km/h";
    showMsg($("mp-msg"), "", "");
    renderGpsList();
    $("measure-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function closePanel() {
    if (gps.watchId !== null) stopGpsWatch();
    $("measure-panel").hidden = true;
  }
  $("btn-mp-close").addEventListener("click", closePanel);

  function afterSaved(text) {
    showMsg($("mp-msg"), text, "ok");
    renderSettings();
    setTimeout(closePanel, 900);
  }

  $("btn-manual-save").addEventListener("click", () => {
    const kmh = parseFloat($("manual-kmh").value);
    const lim = CFG.speedLimitsKmh;
    if (!isFinite(kmh) || kmh < lim.min || kmh > lim.max) {
      showMsg($("mp-msg"), `${lim.min}~${lim.max} km/h 사이로 입력해 주세요.`, "error");
      return;
    }
    const err = saveSpeed(mp.target, { mps: C.kmhToMps(kmh), source: "manual" });
    if (err) { showMsg($("mp-msg"), err, "error"); return; }
    afterSaved(`저장했어요: ${targetName(mp.target)} ${kmh.toFixed(1)} km/h (직접 입력값)`);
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
    $("btn-gps-save").disabled = n < 2;
    $("btn-gps-save").textContent = n >= 2
      ? `평균 저장 (${kmh1(C.averageSpeed(gps.runs))} km/h)`
      : "평균 저장 (2회 이상 측정 필요)";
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
      showMsg($("mp-msg"), "geolocation" in navigator ? why : `${why} 직접 입력을 이용해 주세요.`, "error");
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
      showMsg($("mp-msg"), `${why} 직접 입력을 이용하거나 다시 시도해 주세요.`, "error");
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
    renderGpsList();
  });

  $("btn-gps-save").addEventListener("click", () => {
    if (gps.runs.length < 2) return;
    const avg = C.averageSpeed(gps.runs);
    const err = saveSpeed(mp.target, { mps: avg, source: "gps", runs: gps.runs.slice() });
    if (err) { showMsg($("mp-msg"), err, "error"); return; }
    gps.runs = [];
    renderGpsList();
    afterSaved(`저장했어요: ${targetName(mp.target)} ${kmh1(avg)} km/h (GPS 측정값)`);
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
  /** 계산에 쓸 수 있는 GPS 위치 (정확도 60m 이내, 30초 이내) */
  function usablePos() {
    const p = S.pos;
    return p && p.acc <= GPS_USE_ACCURACY_M && Date.now() - p.t < GPS_STALE_MS ? p : null;
  }
  /** GPS 위치가 이 경로 첫 지점 1.5km 안인지 (아니면 config 거리 = "집 출발 기준") */
  const nearRoute = (path, pos) => C.gpsNearRoute(path, pos, CFG.GPS_MAX_FROM_START_M);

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
    const pos = usablePos();
    const opts = { marginSec: CFG.SAFETY_MARGIN_SEC, modelFor: M.modelFor };
    return C.sortResults(ROUTES.map((route) => {
      // GPS 위치가 경로 첫 지점에서 1.5km 넘게 떨어져 있으면 GPS 거리 대신 config 거리 (집 출발 기준)
      const near = nearRoute(route.path, pos);
      const rem = C.remainingRoute(route, S.passed, near ? pos : null, CFG.church, CFG.GPS_DISTANCE_FACTOR);
      if (rem.invalid) {
        return { route, ok: false, invalid: true, error: "이미 다른 횡단보도를 건너서 이 경로는 쓸 수 없어요." };
      }
      const r = C.computeRoute(rem.route, sp.normal.mps, nowSod, opts);
      r.rem = rem;
      r.homeBased = !near;
      r.gpsFar = !!pos && !near;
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
        sub: route.gpsFar ? "집 출발 기준" : S.gpsError ? "위치 권한 없음" : "위치 찾는 중" };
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
    if (!S.table || $("screen-main").hidden) return;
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
    const best = pickBest(results, nowMs);
    const bestId = best ? best.route.id : null;
    const selId = C.chooseSelected(results, bestId, S.sel.manualId);
    const sel = results.find((r) => r.ok && r.route.id === selId) || null;
    S.lastSel = sel;
    // 다음 실시간 요청에 필요한 교차로 — 걷는 중(선택한 경로 1.5km 안에서 GPS 위치를 씀)엔 다음 횡단보도 하나, 아니면 최대 5곳
    S.poll.ids = C.signalIdsToPoll(results, sel, !!(sel && usablePos() && !sel.homeBased));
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
    if (!S.poll.quotaBlocked && !S.poll.idle && st === "error") return ["warn", "실시간 연결 안 됨 · 예상값"];
    return null;
  }

  /** 아래 경로 카드: 추천이 맨 앞, 누르면 선택 */
  function renderSheet(results, best, selId) {
    const n = sheetNotice();
    if (n) showMsg($("sheet-msg"), n[1], n[0]); else showMsg($("sheet-msg"), "", "");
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
      const tags = (s.homeBased ? '<span class="tag">집 출발 기준</span>' : "") +
        (s.noinfo ? '<span class="tag">정보 없음 포함</span>' : "");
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
  function setMode(mode) {
    S.mode = mode;
    const guide = mode === "guide";
    $("sheet").hidden = guide;
    $("guide-panel").hidden = !guide;
    $("guide-bottom").hidden = !guide;
    S.guide = null;
    S.guideKey = "";
    tick();
    const p = usablePos();
    if (guide && p && S.map && !(S.lastSel && S.lastSel.homeBased)) S.map.setView([p.lat, p.lon], 18);
    else setTimeout(fitSelected, 50);
  }
  $("btn-guide-start").addEventListener("click", () => {
    // 안내 중에는 지금 선택한 경로로 고정
    const cur = document.querySelector(".rcard.sel");
    if (cur) S.sel.manualId = cur.dataset.route;
    setMode("guide");
  });
  $("btn-guide-stop").addEventListener("click", () => setMode("browse"));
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
    S.guide = C.stabilizeGuidance(S.guide, guidanceFor(sel, nowSod, M, sp), nowMs, { holdMs: CFG.GUIDE_HOLD_MS });
    const g = S.guide.shown;
    $("gp-text").className = "gp-text " + (g.kind === "faster" ? "faster" : g.kind === "slower" ? "slower" : "");
    setText($("gp-text"), g.text);
    setHtml($("gp-signal"), next ? A.pillHtml(A.signalNow(CFG.crosswalks[next.key], nowSod, M), "pill big", "span") : "");
    setHtml($("gp-sub"), g.sub ? `${A.ICON_WALKER}<span>${esc(g.sub)}</span>` : "");
  }

  $("btn-locate").addEventListener("click", () => {
    const p = usablePos() || S.pos;
    if (p && S.map) { S.map.setView([p.lat, p.lon], 18); return; }
    showMsg($("sheet-msg"), S.gpsError ? "위치 권한 없음" : "위치 찾는 중", "warn");
  });

  // map.js · poll.js 에서 쓰는 것
  Object.assign(A, {
    C, CFG, S, $, esc, showMsg, ROUTES, CW_KEYS,
    loadCode, clockNow, usablePos, nearRoute, selectRoute,
  });

  // ───────────────────────── 시작 (map.js · poll.js 를 다 읽은 뒤) ─────────────────────────
  document.addEventListener("DOMContentLoaded", () => {
    A.initMap();
    startPositionWatch();
    const needSetup = !loadCode() || !loadSpeeds().normal;
    A.loadSignalTable().then(() => { if (!needSetup) tick(); });
    show(needSetup ? "settings" : "main");

    // 1초마다 화면 갱신. 실시간 요청은 tick 안의 maybePoll 이 필요할 때만 함
    setInterval(tick, 1000);
    // 10분 넘게 꺼져 있다가 다시 보면 "앱을 연 것"으로 보고 모든 교차로를 한 번 불러 기준점을 다시 잡음
    let hiddenAt = 0;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (hiddenAt && Date.now() - hiddenAt >= 10 * 60 * 1000) S.poll.bootstrap = true;
      tick();
    });
  });
})();
