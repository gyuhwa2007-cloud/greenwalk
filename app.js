/*
 * GreenWalk v2 화면 로직
 * - 계산은 calc.js(GreenWalkCalc), 경로·좌표 설정은 config.js(GREENWALK_CONFIG).
 * - 이 파일: 화면 전환, 설정(속도 2개·비밀 코드·안내 거리), 실시간 신호 요청, GPS, 지도, 결과 그리기.
 * - 현재 위치는 메모리에만 두고 저장하지 않습니다(집 좌표를 남기지 않기 위해).
 * - "뛰세요" 안내는 어디에도 없습니다.
 */
(function () {
  "use strict";

  const C = window.GreenWalkCalc;
  const CFG = window.GREENWALK_CONFIG;
  const KEYS = {
    speeds: "greenwalk.speeds",       // { normal: {mps, source, runs?}, fast: {...} }
    oldSpeed: "greenwalk.speed",      // 1번째 버전 저장값 (평소 속도로 옮김)
    code: "greenwalk.accessCode",
    guideM: "greenwalk.guideStartM",
    usage: "greenwalk.apiCalls",      // { date: "YYYY-MM-DD"(KST), count } — 오늘 T-Data 호출 수
    history: "greenwalk.signalHistory", // 관측한 주기·초록·위상 (교차로:방향:요일:시간대)
  };
  const GPS_MAX_ACCURACY_M = 30;   // 측정·건넘 판단에 쓰는 최소 정확도
  const GPS_USE_ACCURACY_M = 60;   // 남은 거리 계산에 쓰는 최소 정확도
  const GPS_STALE_MS = 30000;
  const GPS_MIN_STEP_M = 5;
  const GPS_MIN_SEC = 20;
  const GPS_MIN_DIST_M = 15;
  const GPS_MAX_RUNS = 3;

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

  // ───────────────────────── 설정 읽기 ─────────────────────────
  let ROUTES = [];
  try {
    ROUTES = C.resolveRoutes(CFG);
  } catch (e) {
    showMsg($("global-msg"), e.message, "error");
  }
  const CW_KEYS = Object.keys(CFG.crosswalks);
  const IDS = [...new Set(CW_KEYS.map((k) => Number(CFG.crosswalks[k].crosswalk_id)))].sort((a, b) => a - b);

  // ───────────────────────── 상태 (메모리에만) ─────────────────────────
  const S = {
    table: null,
    sig: {},               // "id:DIR" → 관측 기록(track): 기준점·연속 검증 수·감응식 여부 (calc.updateTrack)
    unknownSig: {},        // "id:DIR" → 마지막으로 "꺼짐/알 수 없음" 상태를 받은 시각(ms)
    hist: loadHistory(),   // 요일·시간대별 관측 기록 (localStorage)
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
    sel: { manualId: null, fittedId: null, shownCardId: null }, lastSel: null, arrows: null, arrowPath: [], arrowKey: "", // 사람이 고른 경로(없으면 추천), 지도를 맞춘 경로, 보이게 넘긴 카드
    mode: "browse",        // "browse" = 경로 카드 / "guide" = 안내 모드
    guide: null, guideKey: "",
    map: null, markers: {}, lines: {}, me: null, meAcc: null,
  };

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
  const kmhText = (sp) => (sp ? `${C.mpsToKmh(sp.mps).toFixed(1)} km/h` : "미설정");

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
        if (S.sel.fittedId) fitRoute(S.sel.fittedId);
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
    $("history-count").textContent = `${Object.keys(S.hist).length}개`;
    $("passed-list").textContent = S.passed.length
      ? S.passed.map((k) => CFG.crosswalks[k].short).join(", ") : "없음";
    updateQuotaUi();
  }

  // 관측 기록 내보내기 (JSON 파일 내려받기)
  $("btn-export-history").addEventListener("click", () => {
    const data = C.buildHistoryExport(S.hist, Date.now());
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `greenwalk-signal-history-${C.kstDateString(Date.now())}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  /** 설정의 "오늘 호출 수: N / 1000" 과 화면 위 한도 표시 */
  function updateQuotaUi() {
    const n = usageToday();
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
    pollSignals(S.poll.ids.length ? S.poll.ids.slice(0, 1) : IDS.slice(0, 1)).then(() => {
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

  // ── GPS 속도 측정 (1번째 버전과 같은 방식) ──
  const gps = { watchId: null, timerId: null, startTime: null, lastPoint: null, distance: 0, runs: [] };

  function renderGpsList() {
    $("gps-list").innerHTML = gps.runs
      .map((mps, i) => `<li>${i + 1}회차: <b>${C.mpsToKmh(mps).toFixed(1)} km/h</b></li>`).join("");
    const n = gps.runs.length;
    $("btn-gps-save").disabled = n < 2;
    $("btn-gps-save").textContent = n >= 2
      ? `평균 저장 (${C.mpsToKmh(C.averageSpeed(gps.runs)).toFixed(1)} km/h)`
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
    if (!("geolocation" in navigator)) {
      showMsg($("mp-msg"), "이 브라우저는 GPS를 지원하지 않아요. 직접 입력을 이용해 주세요.", "error");
      return;
    }
    if (!window.isSecureContext) {
      showMsg($("mp-msg"), "GPS는 https 주소에서만 동작해요.", "error");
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
    afterSaved(`저장했어요: ${targetName(mp.target)} ${C.mpsToKmh(avg).toFixed(1)} km/h (GPS 측정값)`);
  });
  $("btn-gps-reset").addEventListener("click", () => {
    gps.runs = [];
    showMsg($("mp-msg"), "", "");
    renderGpsList();
  });

  // ───────────────────────── 실시간 신호 (필요할 때만) ─────────────────────────
  /**
   * 호출 조건 (T-Data 호출 횟수 줄이기):
   *  - 결과·안내 화면(메인)이 보이고 휴대폰 화면이 켜져 있을 때만 (설정 화면·백그라운드에서는 안 부름)
   *  - 앱을 열 때(또는 10분 넘게 꺼져 있다 다시 볼 때) 경로의 모든 교차로를 한 번 불러 기준점을 먼저 잡음
   *  - 그다음엔 필요한 교차로만: 걷는 중(GPS 위치 있음)엔 추천 경로의 다음 횡단보도 교차로 하나,
   *    결과 보기(GPS 없음)엔 남은 경로들의 교차로 — calc.js signalIdsToPoll
   *  - 교차로마다 간격: 기본 10초, 이어서 계산이 3번 연속 맞은 교차로는 60초 (틀리면 다시 10초)
   *  - 사이 시간에는 기준점으로 1초씩 이어서 계산해 보여 줌 (tick)
   *  - 오늘 호출 수가 900회를 넘게 되면 그날은 그만 (이어서 계산 / 예상값만)
   *  - GPS 로 5분 동안 30m 안에만 있었으면 쉼, 다시 움직이면 다시 시작
   */
  function maybePoll() {
    const now = Date.now();
    S.poll.idle = C.isStationary(S.samples, now,
      { windowMs: CFG.IDLE_WINDOW_MS, radiusM: CFG.IDLE_RADIUS_M });
    let ids;
    if (S.poll.bootstrap) {
      ids = IDS.slice();
    } else {
      ids = S.poll.ids.filter((id) => now >= (S.poll.nextDue[id] || 0));
    }
    S.poll.quotaBlocked = !C.canCallApi(usageToday(),
      Math.max(1, ids.length || S.poll.ids.length), CFG.DAILY_CALL_STOP);
    if (document.hidden || $("screen-main").hidden || S.poll.inflight) return;
    if (!ids.length || S.poll.quotaBlocked) return;
    if (!S.poll.bootstrap && S.poll.idle) return;
    S.poll.bootstrap = false;
    for (const id of ids) S.poll.nextDue[id] = now + CFG.POLL_INTERVAL_MS; // 응답 뒤 다시 정함
    S.poll.inflight = true;
    pollSignals(ids).finally(() => { S.poll.inflight = false; });
  }

  /** 교차로 하나의 다음 확인 간격 (확인할 방향들이 모두 3번 연속 맞았으면 60초) */
  function intervalForId(id) {
    const dirs = [...new Set(CW_KEYS.filter((k) => Number(CFG.crosswalks[k].crosswalk_id) === Number(id))
      .map((k) => CFG.crosswalks[k].direction))];
    const streaks = dirs.map((d) => {
      const tr = S.sig[C.liveKey(id, d)];
      return tr && tr.anchor ? tr.streak || 0 : 0;
    });
    return C.pollIntervalFor(streaks, { streakNeeded: CFG.VERIFY_STREAK,
      fastMs: CFG.POLL_INTERVAL_MS, slowMs: CFG.POLL_VERIFIED_INTERVAL_MS });
  }

  // ── 관측 기록 (localStorage) ──
  function loadHistory() {
    try { return JSON.parse(localStorage.getItem(KEYS.history)) || {}; } catch { return {}; }
  }
  function saveHistory() {
    try { localStorage.setItem(KEYS.history, JSON.stringify(S.hist)); } catch { /* 저장 공간 부족 등은 무시 */ }
  }

  /** 주기·초록 길이 힌트: 그 요일·시간대 관측 기록 → 신호표 구간(없으면 가장 가까운 구간) */
  function baseParams(id, dir, dow, sod) {
    const h = C.historyParams(S.hist, id, dir, dow, C.hourOf(sod));
    if (h && !h.actuated) return h;
    return S.table ? C.scheduleHint(S.table, id, dir, C.dayTypeOf(dow), sod) : null;
  }

  /** /api/signal 응답 하나를 관측 기록에 반영: 기준점 만들기/검증, 주기 계산, 요일·시간대 기록 저장 */
  function ingestSignal(s, nowMs, nowSod) {
    const dow = C.kstDow(nowMs);
    const t = Number.isFinite(s.observedAt) && s.observedAt > 0 ? s.observedAt : nowMs;
    let changed = false;
    for (const [dir, p] of Object.entries(s.peds || {})) {
      const k = C.liveKey(s.id, dir);
      if (!((p.state === "green" || p.state === "red") && p.remainingSec != null)) {
        S.unknownSig[k] = nowMs;
        continue;
      }
      delete S.unknownSig[k];
      const obsSod = nowSod - (nowMs - t) / 1000;
      const hour = C.hourOf(obsSod);
      const obs = { t, state: p.state, remaining: p.remainingSec };
      const tr = C.updateTrack(S.sig[k], obs, baseParams(s.id, dir, dow, obsSod),
        { biasSec: CFG.SIGNAL_BIAS_SEC });
      S.sig[k] = tr;
      const entry = C.historyEntryFromTrack(tr, nowMs, nowSod);
      if (entry && tr.lastObsAt === t) {
        S.hist = C.recordHistory(S.hist, C.historyKey(s.id, dir, dow, hour), entry, nowMs);
        changed = true;
      }
    }
    if (changed) saveHistory();
  }

  // ── 오늘 호출 수 (localStorage, KST 날짜별) ──
  function loadUsage() {
    try { return JSON.parse(localStorage.getItem(KEYS.usage)); } catch { return null; }
  }
  function usageToday() {
    return C.countForDate(loadUsage(), C.kstDateString(Date.now()));
  }
  function addUsage(n) {
    const rec = C.addCallCount(loadUsage(), C.kstDateString(Date.now()), n);
    localStorage.setItem(KEYS.usage, JSON.stringify(rec));
  }
  function setUsageToStop() {
    const today = usageToday();
    if (today < CFG.DAILY_CALL_STOP) addUsage(CFG.DAILY_CALL_STOP - today);
  }

  async function pollSignals(ids) {
    const code = loadCode();
    if (!code) { S.api.status = "nocode"; return; }
    if (S.api.status === "unauthorized" && S.api.badCode === code) return; // 틀린 코드로 계속 요청하지 않음
    if (!ids || !ids.length) return;
    if (!C.canCallApi(usageToday(), ids.length, CFG.DAILY_CALL_STOP)) { S.poll.quotaBlocked = true; return; }
    const t0 = Date.now();
    try {
      const res = await fetch(`${CFG.signalApiUrl}?ids=${ids.join(",")}`, {
        headers: { "X-Access-Code": code }, cache: "no-store",
      });
      const t1 = Date.now();
      // 서버가 T-Data 를 부른 응답(200, 502)만 셈: 교차로 1곳 = 1회
      if (res.status === 200 || res.status === 502) addUsage(ids.length);
      if (res.status === 429) { setUsageToStop(); S.poll.quotaBlocked = true; S.api.status = "error"; return; }
      if (res.status === 401) { S.api.status = "unauthorized"; S.api.badCode = code; return; }
      if (!res.ok) { S.api.status = "error"; return; }
      const body = await res.json();
      // 휴대폰 시계가 크게(3초 이상) 틀렸을 때만 서버 시각에 맞춤
      if (Number.isFinite(body.serverNow)) {
        const age = Number(res.headers.get("Age")) || 0;
        const off = body.serverNow + age * 1000 - (t0 + t1) / 2;
        S.clockOffsetMs = Math.abs(off) > 3000 ? off : 0;
      }
      const nowMs = Date.now() + S.clockOffsetMs;
      const nowSod = C.kstSecondsOfDay(new Date(nowMs));
      for (const s of body.signals || []) {
        if (s && !s.error && s.peds) ingestSignal(s, nowMs, nowSod);
      }
      for (const id of ids) S.poll.nextDue[id] = Date.now() + intervalForId(id);
      S.api.status = "ok";
    } catch {
      // 서버까지 갔는지 알 수 없으므로 한도 계산에는 보수적으로 셈
      addUsage(ids.length);
      S.api.status = "error";
    }
  }

  /**
   * 지금 시각 기준 신호 모델 모음 (교차로·방향별, 매초 새로 만듦)
   *  실시간(20초 이내) → 이어서 계산(기준점, 최대 60분·구간 끝까지) → 관측 기록(요일·시간대)
   *  → 신호표(요일 종류의 그 시각 구간) → 정보 없음
   *  감응식(신호표 actuated, config actuated, 관측으로 판단)은 실시간만 → 없으면 정보 없음
   */
  function signalModels(nowMs, nowSod) {
    const dow = C.kstDow(nowMs);
    const dayType = C.dayTypeOf(dow);
    const cache = {};
    function modelFor(id, dir) {
      const k = C.liveKey(id, dir);
      if (k in cache) return cache[k];
      const tr = S.sig[k];
      const fixedActuated = CW_KEYS.some((key) => {
        const cw = CFG.crosswalks[key];
        return Number(cw.crosswalk_id) === Number(id) && cw.direction === dir && cw.actuated;
      });
      const actuated = fixedActuated || C.isActuatedDir(S.table, id, dir) || !!(tr && tr.actuated);
      const chain = C.chainFromTrack(tr, nowMs, nowSod, {
        table: S.table, id, dir, dayType, freshSec: CFG.LIVE_MAX_AGE_SEC, maxSec: CFG.ANCHOR_MAX_SEC,
        liveOnly: actuated, hint: S.table ? C.scheduleHint(S.table, id, dir, dayType, nowSod) : null });
      cache[k] = C.makeSignalModel(S.table, id, dir, null, {
        strict: true, chain, actuated, dow, dayType,
        history: (h) => C.historyParams(S.hist, id, dir, dow, h),
      });
      return cache[k];
    }
    function unknownNow(id, dir) {
      const t = S.unknownSig[C.liveKey(id, dir)];
      return !!t && nowMs - t <= CFG.LIVE_MAX_AGE_SEC * 1000;
    }
    return { modelFor, unknownNow };
  }

  // ───────────────────────── GPS (걷는 중) ─────────────────────────
  function startPositionWatch() {
    if (!("geolocation" in navigator)) { S.gpsError = "이 브라우저는 GPS를 지원하지 않아요."; return; }
    if (!window.isSecureContext) { S.gpsError = "GPS는 https 주소에서만 동작해요."; return; }
    navigator.geolocation.watchPosition(onPosition, (err) => {
      S.gpsError = err.code === 1 ? "위치 권한이 꺼져 있어요. 설정 거리로 계산해요." : "위치를 찾는 중이에요.";
    }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
  }

  function onPosition(p) {
    const { latitude: lat, longitude: lon, accuracy: acc } = p.coords;
    S.pos = { lat, lon, acc, t: Date.now() };
    S.gpsError = "";
    drawMe(lat, lon, acc);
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
  function usablePos() {
    const p = S.pos;
    return p && p.acc <= GPS_USE_ACCURACY_M && Date.now() - p.t < GPS_STALE_MS ? p : null;
  }

  $("btn-reset-progress").addEventListener("click", () => {
    S.passed = [];
    S.tracks = {};
    S.guide = null;
    S.best = { id: null, since: 0 };
    renderSettings();
  });

  // ───────────────────────── 지도 (Leaflet + CARTO Voyager 타일, 키 없으면 OSM) ─────────────────────────
  // 아이콘은 모두 인라인 SVG (이모티콘 쓰지 않음)
  const BLUE = "#1E6FFF";
  const ICON_WALKER = `<svg class="walker" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="${BLUE}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13" cy="4" r="2" fill="${BLUE}" stroke="none"/><path d="M12.5 8l-2 6 3 2.5 1 5M10.5 14l-1.5 3.5-2.5 3M12.5 8l2.5 3h3M12.5 8L9 10l-1.5 3"/></svg>`;
  const ICON_PIN = `<svg viewBox="0 0 46 56" width="46" height="56" aria-hidden="true"><path d="M23 2C11.4 2 2 11.2 2 22.6 2 37 23 54 23 54S44 37 44 22.6C44 11.2 34.6 2 23 2z" fill="#F04452" stroke="#fff" stroke-width="2"/><text x="23" y="27" text-anchor="middle" font-size="12" font-weight="700" fill="#fff" font-family="Pretendard, sans-serif">도착</text></svg>`;
  const arrowSvg = (deg) => `<svg viewBox="0 0 12 12" width="12" height="12" style="transform:rotate(${deg}deg)" aria-hidden="true"><path d="M3.5 2.5L8 6l-4.5 3.5" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  function initMap() {
    if (typeof L === "undefined") {
      $("map").innerHTML = '<p class="notice" style="margin:70px 12px">지도를 불러오지 못했어요.</p>';
      return;
    }
    const c0 = CFG.crosswalks[CW_KEYS[0]];
    const map = L.map("map", { zoomControl: false, attributionControl: true })
      .setView([c0.lat, c0.lon], 17); // 처음 보기 (선택한 경로 전체로 맞춤)
    // 지도 타일: CARTO Voyager (밝고 단순). 2026-09-25 부터 CARTO 래스터 타일은 API 키가 있어야 나옴 →
    // config.js 의 CARTO_BASEMAP_KEY 가 비어 있으면 OpenStreetMap 기본 타일을 씀 (키 없이 워터마크 타일이 뜨는 것 방지)
    const cartoKey = String(CFG.CARTO_BASEMAP_KEY || "").trim();
    const tiles = cartoKey
      ? L.tileLayer("https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=" + encodeURIComponent(cartoKey), {
        subdomains: "abcd", maxZoom: 20,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
      })
      : L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      });
    tiles.addTo(map);
    S.map = map;
    map.createPane("routesDim").style.zIndex = 410;   // 선택 안 된 경로
    map.createPane("routesSel").style.zIndex = 420;   // 선택한 경로 (맨 위)
    map.createPane("routeArrows").style.zIndex = 430; // 진행 방향 화살표
    map.getPane("routeArrows").style.pointerEvents = "none";

    // 경로 선: 선택 안 됨 = 회청색 굵기 5 / 선택 = 흰 테두리 + 파랑 굵기 8 + 흰 화살표. 누르면 그 경로 선택
    for (const r of ROUTES) {
      const pick = (e) => { if (e) L.DomEvent.stopPropagation(e); selectRoute(r.id, true); };
      const hit = L.polyline([], { pane: "routesDim", color: "#000", weight: 22, opacity: 0, interactive: true }).addTo(map);
      const dim = L.polyline([], { pane: "routesDim", color: "#A8B5C8", weight: 5, opacity: 1, interactive: false,
        lineCap: "round", lineJoin: "round" }).addTo(map);
      const outline = L.polyline([], { pane: "routesSel", color: "#fff", weight: 12, opacity: 1, interactive: false,
        lineCap: "round", lineJoin: "round" });
      const main = L.polyline([], { pane: "routesSel", color: BLUE, weight: 8, opacity: 1, interactive: false,
        lineCap: "round", lineJoin: "round" });
      // 현재 위치 → 첫 지점: 파란 동그란 점선
      const dash = L.polyline([], { pane: "routesSel", color: BLUE, weight: 6, opacity: 1, dashArray: "0.1 11",
        lineCap: "round", interactive: false });
      hit.on("click", pick);
      const bubble = L.marker(r.bubble ? r.bubble.at : [c0.lat, c0.lon], { keyboard: false, zIndexOffset: 500 }).on("click", pick);
      S.lines[r.id] = { hit, dim, outline, main, dash, bubble, html: "", key: "", sel: false, shown: false };
    }
    S.arrows = L.layerGroup().addTo(map);
    // 횡단보도: 양 끝을 잇는 짧은 줄무늬 + 신호 알약
    for (const key of CW_KEYS) {
      const cw = CFG.crosswalks[key];
      if (cw.ends) {
        L.polyline(cw.ends, { color: "#fff", weight: 7, opacity: 1, interactive: false }).addTo(map);
        L.polyline(cw.ends, { color: "#8A8F98", weight: 7, opacity: 0.9, dashArray: "2 3", interactive: false }).addTo(map);
      }
      S.markers[key] = { marker: L.marker([cw.lat, cw.lon], { keyboard: false, zIndexOffset: 1000 }).addTo(map),
        html: "", w: 0, h: 0, anchor: [0, 0] };
    }
    // 도착(교회): 빨간 물방울 핀 + 흰 글씨 "도착"
    const ch = CFG.church;
    L.marker([ch.lat, ch.lon], {
      icon: L.divIcon({ className: "pin-icon", html: ICON_PIN, iconSize: [46, 56], iconAnchor: [23, 54] }),
      title: ch.label, zIndexOffset: 1200, keyboard: false,
    }).addTo(map);
    map.on("zoomend", () => { layoutBubbles(); drawArrows(); });
  }

  /** 현재 위치 파란 점 (첫 위치가 잡힐 때 만듦) */
  function drawMe(lat, lon, acc) {
    if (!S.map) return;
    if (!S.me) {
      S.meAcc = L.circle([lat, lon], { radius: acc, color: BLUE, weight: 1, fillColor: BLUE, fillOpacity: 0.08, interactive: false }).addTo(S.map);
      S.me = L.circleMarker([lat, lon], { radius: 8, color: "#fff", weight: 3, fillColor: BLUE, fillOpacity: 1 }).addTo(S.map);
      return;
    }
    S.me.setLatLng([lat, lon]);
    S.meAcc.setLatLng([lat, lon]).setRadius(acc);
  }

  /** 지도를 경로 하나가 다 보이게 맞춤 (아래 카드·위 안내에 가리지 않게 여백) */
  function fitRoute(id) {
    if (!S.map) return;
    const r = ROUTES.find((x) => x.id === id);
    if (!r || !r.path) return;
    const pts = r.path.slice();
    const p = usablePos();
    if (p && C.gpsNearRoute(r.path, p, CFG.GPS_MAX_FROM_START_M)) pts.push([p.lat, p.lon]);
    const sheet = S.mode === "guide" ? $("guide-bottom") : $("sheet");
    const bottom = sheet && !sheet.hidden ? sheet.offsetHeight : 90;
    const top = S.mode === "guide" ? ($("guide-panel").offsetHeight || 140) + 70 : 60;
    S.map.fitBounds(pts, { paddingTopLeft: [40, top], paddingBottomRight: [70, bottom + 30], maxZoom: 18 });
  }

  /** 알약·말풍선 글자 폭 재기 (겹침 계산용) */
  let measureCtx = null;
  function textWidth(text, weight, px) {
    if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
    const fam = getComputedStyle(document.body).fontFamily || "sans-serif";
    measureCtx.font = `${weight} ${px}px ${fam}`;
    return Math.ceil(measureCtx.measureText(text).width);
  }

  /** 신호 알약을 횡단보도 점의 어느 쪽에 붙일지 (n/s/e/w) */
  function pillAnchor(side, w, h) {
    const g = 6;
    switch (side) {
      case "n": return [w / 2, h + g];
      case "s": return [w / 2, -g];
      case "w": return [w + g, h / 2];
      default: return [-g, h / 2]; // "e"
    }
  }

  /**
   * 말풍선 자리 잡기: 선택한 경로 → 추천 → 나머지 순서로, 서로·신호 알약과 겹치지 않는 쪽을 고름 (calc.placeBubbles)
   * 꼬리(삼각형)는 고른 쪽에 맞춰 선을 가리킴. 확대/축소하면 다시 계산
   */
  function layoutBubbles() {
    if (!S.map) return;
    const obstacles = [];
    for (const key of Object.keys(S.markers)) {
      const m = S.markers[key];
      if (!m.w) continue;
      const cw = CFG.crosswalks[key];
      const p = S.map.latLngToContainerPoint([cw.lat, cw.lon]);
      obstacles.push({ left: p.x - m.anchor[0], top: p.y - m.anchor[1], w: m.w, h: m.h });
    }
    const items = [];
    for (const r of ROUTES) {
      const L1 = S.lines[r.id];
      if (!L1.shown) continue;
      const p = S.map.latLngToContainerPoint(r.bubble.at);
      const w = Math.max(textWidth(L1.tTop, 600, L1.sel ? 12 : 11), textWidth(L1.tMain, 800, L1.sel ? 17 : 14)) + 18;
      items.push({ id: r.id, x: p.x, y: p.y, w, h: L1.sel ? 46 : 38, side: r.bubble.side, rank: L1.sel ? 0 : L1.best ? 1 : 2 });
    }
    items.sort((a, b) => a.rank - b.rank);
    const pos = C.placeBubbles(items, obstacles);
    for (const it of items) {
      const L1 = S.lines[it.id];
      const q = pos[it.id];
      const anchor = [Math.round(it.x - q.left), Math.round(it.y - q.top)];
      const html = `<div class="bub t-${q.side}${L1.sel ? " sel" : ""}"><small>${esc(L1.tTop)}</small><b>${esc(L1.tMain)}</b></div>`;
      const key = html + "|" + anchor.join(",") + "|" + it.w;
      if (L1.key === key) continue;
      L1.key = key;
      L1.bubble.setIcon(L.divIcon({ className: "bubble-icon", html, iconSize: [it.w, it.h], iconAnchor: anchor }));
      L1.bubble.setZIndexOffset(L1.sel ? 900 : 500);
    }
  }

  /** 선택한 경로 위에 진행 방향 작은 흰 화살표 (화면에서 약 70px 간격) */
  function drawArrows() {
    if (!S.map || !S.arrows) return;
    const pts = S.arrowPath || [];
    const key = S.map.getZoom() + "|" + JSON.stringify(pts);
    if (key === S.arrowKey) return;
    S.arrowKey = key;
    S.arrows.clearLayers();
    if (pts.length < 2) return;
    const px = pts.map((p) => S.map.project(p, S.map.getZoom()));
    const gap = 70;
    let carry = gap / 2;
    for (let i = 0; i < px.length - 1; i++) {
      const a = px[i], b = px[i + 1];
      const len = a.distanceTo(b);
      const deg = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
      let d = carry;
      while (d < len) {
        const t = d / len;
        const ll = S.map.unproject(L.point(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t), S.map.getZoom());
        L.marker(ll, { pane: "routeArrows", interactive: false, keyboard: false,
          icon: L.divIcon({ className: "arrow-icon", html: arrowSvg(Math.round(deg)), iconSize: [12, 12], iconAnchor: [6, 6] }) })
          .addTo(S.arrows);
        d += gap;
      }
      carry = d - len;
    }
  }

  /** 횡단보도 하나의 지금 신호: 색, 남은 초, 출처(실시간 / 이어서 / 예상 / 정보 없음) */
  function signalNow(cw, nowSod, M) {
    const model = S.table ? M.modelFor(cw.crosswalk_id, cw.direction) : null;
    const st = model ? model.stateAt(nowSod) : null;
    if (!st || st.source === "none") return { tone: "gray", sec: null, noinfo: true };
    const sec = st.isGreen ? st.remaining : st.nextGreenStart - nowSod;
    return { tone: st.isGreen ? "green" : "red", sec: Math.max(0, Math.ceil(sec - 1e-6)), source: st.source };
  }
  /** 알약 안 글자: "23초" / 정보 없음 "–" */
  const pillText = (s) => (s.noinfo ? "–" : `${s.sec}초`);

  function updateMarkers(nowSod, M, routeKeys) {
    const counts = { live: 0, chain: 0 };
    for (const key of CW_KEYS) {
      const cw = CFG.crosswalks[key];
      const s = signalNow(cw, nowSod, M);
      if (s.source === "live") counts.live++;
      if (s.source === "chain") counts.chain++;
      const m = S.markers[key];
      if (!S.map || !m) continue;
      // 선택한 경로의 횡단보도만 크게, 나머지는 작고 반투명
      const sel = routeKeys.has(key);
      const text = pillText(s);
      const html = `<div class="pill${sel ? " sel" : ""}"><i class="dot ${s.tone}"></i>${text}</div>`;
      if (m.html !== html) {
        m.html = html;
        const h = sel ? 26 : 20;
        const w = textWidth(text, 700, sel ? 15 : 12) + (sel ? 10 + 5 + 17 : 8 + 5 + 13) + 2;
        m.w = w; m.h = h; m.anchor = pillAnchor(cw.labelSide, w, h);
        m.marker.setIcon(L.divIcon({ className: "sig-icon", html, iconSize: [w, h], iconAnchor: m.anchor }));
        m.marker.setZIndexOffset(sel ? 1100 : 1000);
      }
    }
    return counts;
  }

  /** 경로 선·말풍선 그리기: 선택한 경로만 강조 */
  function drawRoutes(results, bestId, selId) {
    if (!S.map) return;
    const pos = usablePos();
    S.arrowPath = [];
    for (const r of ROUTES) {
      const L1 = S.lines[r.id];
      const res = results.find((x) => x.route.id === r.id);
      // 안내 모드에서는 선택한 경로만 보여 줌
      const usable = res && !res.invalid && (S.mode !== "guide" || r.id === selId);
      const sel = usable && r.id === selId;
      // GPS 위치가 첫 지점에서 1.5km 넘으면 점선 없이 경로만 (집 출발 기준)
      const near = pos && C.gpsNearRoute(r.path, pos, CFG.GPS_MAX_FROM_START_M);
      const geo = usable ? C.pathFromPosition(r.path, sel && near ? pos : null) : { solid: [], dashed: null };
      L1.hit.setLatLngs(usable ? r.path : []);
      L1.dim.setLatLngs(usable && !sel ? r.path : []);
      if (sel) {
        L1.outline.setLatLngs(geo.solid).addTo(S.map);
        L1.main.setLatLngs(geo.solid).addTo(S.map);
        L1.dash.setLatLngs(geo.dashed || []).addTo(S.map);
        S.arrowPath = geo.solid;
      } else {
        L1.outline.remove(); L1.main.remove(); L1.dash.remove();
      }
      // 말풍선: 위 줄 "추천"/"경로 D", 아래 줄 "17분" — 선택된 것만 파란 배경, 나머지는 작게
      if (!usable || !res.ok || !r.bubble) { L1.bubble.remove(); L1.shown = false; L1.key = ""; continue; }
      const sm = C.routeSummary(res, r.id === bestId);
      L1.tTop = sm.title;
      L1.tMain = sm.minutesText;
      L1.sel = sel;
      L1.best = r.id === bestId;
      L1.shown = true;
      if (!S.map.hasLayer(L1.bubble)) L1.bubble.addTo(S.map);
    }
    layoutBubbles();
    drawArrows();
  }

  // ───────────────────────── 경로 선택 ─────────────────────────
  /** 경로 선택 (카드·선·말풍선을 누름). 지도를 그 경로에 맞춤 */
  function selectRoute(id, byUser) {
    if (byUser) S.sel.manualId = id;
    S.sel.fittedId = id;
    fitRoute(id);
    tick();
  }

  // ───────────────────────── 계산 + 그리기 (1초마다) ─────────────────────────
  function computeAll(nowSod, M, sp) {
    const pos = usablePos();
    const opts = { marginSec: CFG.SAFETY_MARGIN_SEC, modelFor: M.modelFor };
    return C.sortResults(ROUTES.map((route) => {
      // GPS 위치가 경로 첫 지점에서 1.5km 넘게 떨어져 있으면 GPS 거리 대신 config 거리 (집 출발 기준)
      const near = C.gpsNearRoute(route.path, pos, CFG.GPS_MAX_FROM_START_M);
      const rem = C.remainingRoute(route, S.passed, near ? pos : null, CFG.church, CFG.GPS_DISTANCE_FACTOR);
      if (rem.invalid) {
        return { route, ok: false, invalid: true, error: "이미 다른 횡단보도를 건너서 이 경로는 쓸 수 없어요." };
      }
      const r = C.computeRoute(rem.route, S.table, sp.normal.mps, nowSod, opts);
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
    // 비교는 compareSod: 신호 정보 없는 횡단보도가 있는 경로는 최악 대기 기준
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
    const guideM = loadGuideM();
    if (D > guideM) {
      return { kind: "far", tone: "gray", text: "평소처럼 걸어가세요",
        sub: `${next.short} · ${Math.round(D)} m` };
    }
    const model = M.modelFor(next.crosswalkId, next.direction);
    if (!model) return { kind: "noinfo", tone: "gray", text: "신호 정보 없음 – 신호 보고 건너세요", sub: next.short };
    const g = C.speedGuidance({
      model, nowSod, distance_m: D, length_m: next.length,
      normalMps: sp.normal.mps, fastMps: sp.fast ? sp.fast.mps : null,
      marginSec: CFG.SAFETY_MARGIN_SEC,
    });
    g.sub = `${next.short} · ${Math.round(D)} m`;
    return g;
  }

  function tick() {
    updateQuotaUi();
    if (!S.table || $("screen-main").hidden) return;
    const nowMs = Date.now() + S.clockOffsetMs;
    const nowSod = C.kstSecondsOfDay(new Date(nowMs));
    const M = signalModels(nowMs, nowSod);

    const sp = loadSpeeds();
    if (!sp.normal) {
      S.poll.ids = [];
      updateBadge(updateMarkers(nowSod, M, new Set()));
      showMsg($("sheet-msg"), "평소 속도 설정 필요 · 설정", "warn");
      setHtml($("cards"), "");
      return;
    }

    const results = computeAll(nowSod, M, sp);
    const best = pickBest(results, nowMs);
    const selId = C.chooseSelected(results, best ? best.route.id : null, S.sel.manualId);
    const sel = results.find((r) => r.ok && r.route.id === selId) || null;
    S.lastSel = sel;
    // 다음 실시간 요청에 필요한 교차로 (걷는 중 = GPS 위치가 잡혀 있음) — 선택한 경로 기준
    // 걷는 중 = 선택한 경로 1.5km 안에서 GPS 위치를 쓰는 중 → 다음 횡단보도 하나만, 아니면 최대 5곳
    S.poll.ids = C.signalIdsToPoll(results, sel, !!(sel && usablePos() && !sel.homeBased));
    maybePoll();
    const routeKeys = new Set(sel ? sel.steps.filter((s) => s.type === "crosswalk").map((s) => s.key) : []);
    updateBadge(updateMarkers(nowSod, M, routeKeys));
    drawRoutes(results, best ? best.route.id : null, selId);
    renderSheet(results, best, selId);
    renderGuide(sel, nowSod, nowMs, M, sp);
    if (selId && S.sel.fittedId === null) { S.sel.fittedId = selId; fitRoute(selId); } // 처음 한 번 맞춤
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
        <div class="rc-time">${ICON_WALKER}<b>${s.minutes}</b><span>분</span></div>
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
    if (guide) {
      const p = usablePos();
      if (p && S.map && !(S.lastSel && S.lastSel.homeBased)) S.map.setView([p.lat, p.lon], 18);
      else if (S.sel.fittedId) setTimeout(() => fitRoute(S.sel.fittedId), 50);
    } else if (S.sel.fittedId) {
      setTimeout(() => fitRoute(S.sel.fittedId), 50);
    }
  }
  $("btn-guide-start").addEventListener("click", () => {
    // 안내 중에는 지금 선택한 경로로 고정
    const cur = document.querySelector(".rcard.sel");
    if (cur) S.sel.manualId = cur.dataset.route;
    setMode("guide");
  });
  $("btn-guide-stop").addEventListener("click", () => setMode("browse"));
  // 경로 보기: 선택한 경로 전체로 지도 맞춤 (아래 버튼 줄, 오른쪽 동그란 버튼 같음)
  const fitSelected = () => { if (S.sel.fittedId) fitRoute(S.sel.fittedId); };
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
    let sig = "";
    if (next) {
      const s = signalNow(CFG.crosswalks[next.key], nowSod, M);
      sig = `<span class="pill big"><i class="dot ${s.tone}"></i>${pillText(s)}</span>`;
    }
    setHtml($("gp-signal"), sig);
    setHtml($("gp-sub"), g.sub ? `${ICON_WALKER}<span>${esc(g.sub)}</span>` : "");
  }

  $("btn-locate").addEventListener("click", () => {
    const p = usablePos() || S.pos;
    if (p && S.map) { S.map.setView([p.lat, p.lon], 18); return; }
    showMsg($("sheet-msg"), S.gpsError ? "위치 권한 없음" : "위치 찾는 중", "warn");
  });

  // ───────────────────────── 시작 ─────────────────────────
  async function loadSignalTable() {
    try {
      const res = await fetch(CFG.signalTableUrl, { cache: "no-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      S.table = await res.json();
      const du = S.table.days_used || {};
      const n = (k) => (du[k] || []).length;
      const total = n("weekday") + n("saturday") + n("sunday");
      const label = { weekday: "평일", saturday: "토요일", sunday: "일요일" }[C.dayTypeOf(C.kstDow(Date.now()))];
      $("data-info").textContent = `예상 신호 데이터: 신호표 v${S.table.version || "?"}` +
        (total ? ` · ${total}일 관측(평일 ${n("weekday")} · 토 ${n("saturday")} · 일 ${n("sunday")})` : "") +
        ` · 오늘은 ${label} 표 사용 (공휴일은 따로 구분하지 않음)`;
    } catch (e) {
      showMsg($("global-msg"),
        `신호표(${CFG.signalTableUrl})를 불러오지 못했어요. 파일을 직접 열었다면 웹 서버로 열어 주세요. (${e.message})`,
        "error");
    }
  }

  initMap();
  startPositionWatch();
  const needSetup = !loadCode() || !loadSpeeds().normal;
  loadSignalTable().then(() => { if (!needSetup) tick(); });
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
})();
