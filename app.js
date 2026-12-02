/*
 * GreenWalk 화면 로직
 * - 계산은 calc.js(GreenWalkCalc), 경로 설정은 config.js(GREENWALK_CONFIG) 에 있습니다.
 * - 이 파일은 화면 전환, 속도 설정(GPS/직접 입력), 결과 그리기만 담당합니다.
 */
(function () {
  "use strict";

  const C = window.GreenWalkCalc;
  const CFG = window.GREENWALK_CONFIG;
  const SPEED_KEY = "greenwalk.speed";   // localStorage 키
  const GPS_MAX_ACCURACY_M = 30;         // 이보다 부정확한 GPS 위치는 버림
  const GPS_MIN_STEP_M = 5;              // 제자리 흔들림(지터)을 거리로 세지 않도록 최소 이동 간격
  const GPS_MIN_SEC = 20;                // 너무 짧은 측정은 무효
  const GPS_MIN_DIST_M = 15;
  const GPS_MAX_RUNS = 3;                // 평균에 쓰는 측정 횟수

  let signalTable = null;
  let currentDest = null;

  const $ = (id) => document.getElementById(id);

  /** HTML 특수문자 이스케이프 (config 문자열을 안전하게 출력) */
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function showMsg(el, text, kind) {
    el.textContent = text;
    el.className = "notice " + (kind || "");
    el.hidden = !text;
  }

  // ───────────────────────── 화면 전환 ─────────────────────────
  function show(screen) {
    for (const s of ["home", "settings", "result"]) {
      $("screen-" + s).hidden = s !== screen;
    }
    $("btn-back").hidden = screen === "home";
    if (screen === "home") renderSpeedSummary();
    window.scrollTo(0, 0);
  }

  // ───────────────────────── 속도 저장/불러오기 ─────────────────────────
  /** 저장 형식: { mps, source: "gps" | "manual", runs?: [mps...], savedAt } */
  function loadSpeed() {
    try {
      const v = JSON.parse(localStorage.getItem(SPEED_KEY));
      return v && v.mps > 0 ? v : null;
    } catch { return null; }
  }
  function saveSpeed(obj) {
    localStorage.setItem(SPEED_KEY, JSON.stringify({ ...obj, savedAt: new Date().toISOString() }));
  }
  function sourceText(sp) {
    if (sp.source === "gps") return `GPS 측정값 (${sp.runs ? sp.runs.length : "?"}회 평균)`;
    return "직접 입력값";
  }
  function inRange(kmh) {
    return kmh >= CFG.speedLimitsKmh.min && kmh <= CFG.speedLimitsKmh.max;
  }

  function renderSpeedSummary() {
    const sp = loadSpeed();
    if (!sp) {
      $("speed-summary").textContent = "미설정";
      $("speed-source").textContent = "먼저 걷는 속도를 설정해 주세요.";
      return;
    }
    $("speed-summary").textContent = `${C.mpsToKmh(sp.mps).toFixed(1)} km/h`;
    $("speed-source").textContent = `${sourceText(sp)} · ${sp.mps.toFixed(2)} m/s`;
  }

  // ───────────────────────── 설정: 탭 ─────────────────────────
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
      $("tab-gps").hidden = tab.dataset.tab !== "gps";
      $("tab-manual").hidden = tab.dataset.tab !== "manual";
    });
  });

  // ───────────────────────── 설정: 직접 입력 ─────────────────────────
  $("btn-manual-save").addEventListener("click", () => {
    const kmh = parseFloat($("manual-kmh").value);
    if (!isFinite(kmh) || !inRange(kmh)) {
      showMsg($("manual-msg"), `${CFG.speedLimitsKmh.min}~${CFG.speedLimitsKmh.max} km/h 사이로 입력해 주세요.`, "error");
      return;
    }
    saveSpeed({ mps: C.kmhToMps(kmh), source: "manual" });
    showMsg($("manual-msg"), `저장했어요: ${kmh.toFixed(1)} km/h (직접 입력값)`, "ok");
    setTimeout(() => show("home"), 700);
  });

  // ───────────────────────── 설정: GPS 측정 ─────────────────────────
  const gps = {
    watchId: null, timerId: null,
    startTime: null, lastPoint: null, distance: 0,
    runs: [], // 이번 설정에서 측정한 속도(m/s)
  };

  function renderGpsList() {
    const ol = $("gps-list");
    ol.innerHTML = gps.runs
      .map((mps, i) => `<li>${i + 1}회차: <b>${C.mpsToKmh(mps).toFixed(1)} km/h</b></li>`)
      .join("");
    const n = gps.runs.length;
    $("btn-gps-save").disabled = n < 2;
    $("btn-gps-save").textContent = n >= 2
      ? `평균 저장 (${C.mpsToKmh(C.averageSpeed(gps.runs)).toFixed(1)} km/h)`
      : `평균 저장 (2회 이상 측정 필요)`;
    $("btn-gps-reset").hidden = n === 0;
    $("btn-gps-start").disabled = n >= GPS_MAX_RUNS;
    if (n >= GPS_MAX_RUNS) $("btn-gps-start").textContent = "3회 측정 완료";
    else $("btn-gps-start").textContent = n === 0 ? "측정 시작" : `${n + 1}회차 측정 시작`;
  }

  function onGpsPosition(pos) {
    const { latitude, longitude, accuracy } = pos.coords;
    $("gps-acc").textContent = `±${Math.round(accuracy)} m`;
    if (accuracy > GPS_MAX_ACCURACY_M) return; // 부정확한 위치는 무시

    const p = { lat: latitude, lon: longitude, t: pos.timestamp };
    if (!gps.lastPoint) {
      // 정확한 첫 위치를 잡은 순간부터 시간을 잽니다.
      gps.lastPoint = p;
      gps.startTime = p.t;
      return;
    }
    const step = C.haversineMeters(gps.lastPoint.lat, gps.lastPoint.lon, p.lat, p.lon);
    if (step >= GPS_MIN_STEP_M) {
      gps.distance += step;
      gps.lastPoint = p;
    }
    gps.lastTime = p.t;
  }

  function tickGps() {
    const sec = gps.startTime ? (Date.now() - gps.startTime) / 1000 : 0;
    $("gps-time").textContent = gps.startTime ? C.formatDuration(sec) : "위치 찾는 중";
    $("gps-dist").textContent = `${Math.round(gps.distance)} m`;
  }

  $("btn-gps-start").addEventListener("click", () => {
    if (!("geolocation" in navigator)) {
      showMsg($("gps-msg"), "이 브라우저는 GPS를 지원하지 않아요. 직접 입력을 이용해 주세요.", "error");
      return;
    }
    if (!window.isSecureContext) {
      showMsg($("gps-msg"), "GPS는 https 주소에서만 동작해요.", "error");
      return;
    }
    Object.assign(gps, { startTime: null, lastPoint: null, lastTime: null, distance: 0 });
    showMsg($("gps-msg"), "", "");
    $("gps-live").hidden = false;
    $("btn-gps-start").hidden = true;
    $("btn-gps-stop").hidden = false;
    tickGps();

    gps.watchId = navigator.geolocation.watchPosition(onGpsPosition, (err) => {
      stopGpsWatch();
      const why = err.code === 1 ? "위치 권한이 거부되었어요." : "위치를 가져오지 못했어요.";
      showMsg($("gps-msg"), `${why} 직접 입력을 이용하거나 다시 시도해 주세요.`, "error");
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    gps.timerId = setInterval(tickGps, 1000);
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
    // 마지막으로 이동이 인정된 시각이 아니라 "끝"을 누른 시각까지를 걸은 시간으로 봅니다.
    const sec = gps.startTime ? (Date.now() - gps.startTime) / 1000 : 0;
    if (sec < GPS_MIN_SEC || gps.distance < GPS_MIN_DIST_M) {
      showMsg($("gps-msg"),
        `측정이 너무 짧거나 위치가 잘 안 잡혔어요 (${C.formatDuration(sec)}, ${Math.round(gps.distance)} m). 약 1분 걸어 주세요.`,
        "error");
      return;
    }
    const mps = gps.distance / sec;
    const kmh = C.mpsToKmh(mps);
    if (!inRange(kmh)) {
      showMsg($("gps-msg"),
        `측정값 ${kmh.toFixed(1)} km/h 는 허용 범위(${CFG.speedLimitsKmh.min}~${CFG.speedLimitsKmh.max})를 벗어나 버렸어요. 다시 측정해 주세요.`,
        "error");
      return;
    }
    gps.runs.push(mps);
    showMsg($("gps-msg"), `${gps.runs.length}회차: ${Math.round(gps.distance)} m / ${C.formatDuration(sec)} = ${kmh.toFixed(1)} km/h`, "ok");
    renderGpsList();
  });

  $("btn-gps-save").addEventListener("click", () => {
    if (gps.runs.length < 2) return;
    const avg = C.averageSpeed(gps.runs);
    saveSpeed({ mps: avg, source: "gps", runs: gps.runs.slice() });
    showMsg($("gps-msg"), `저장했어요: ${C.mpsToKmh(avg).toFixed(1)} km/h (GPS 측정값)`, "ok");
    gps.runs = [];
    renderGpsList();
    setTimeout(() => show("home"), 700);
  });

  $("btn-gps-reset").addEventListener("click", () => {
    gps.runs = [];
    showMsg($("gps-msg"), "", "");
    renderGpsList();
  });

  // ───────────────────────── 도착지 버튼 ─────────────────────────
  function renderDestinations() {
    const box = $("destination-buttons");
    box.innerHTML = "";
    for (const dest of CFG.destinations) {
      const b = document.createElement("button");
      b.className = "btn primary dest";
      b.textContent = dest.label;
      b.addEventListener("click", () => startTrip(dest));
      box.appendChild(b);
    }
  }

  function startTrip(dest) {
    if (!loadSpeed()) {
      alert("먼저 걷는 속도를 설정해 주세요.");
      show("settings");
      return;
    }
    if (!signalTable) {
      showMsg($("global-msg"), "신호표를 아직 불러오지 못했어요.", "error");
      return;
    }
    currentDest = dest;
    renderResult(dest, C.kstSecondsOfDay(new Date())); // 누르는 순간 = 출발 시각
    show("result");
  }

  $("btn-recalc").addEventListener("click", () => {
    if (currentDest) renderResult(currentDest, C.kstSecondsOfDay(new Date()));
  });

  // ───────────────────────── 결과 그리기 ─────────────────────────
  function renderResult(dest, departSod) {
    const sp = loadSpeed();
    const results = C.computeAllRoutes(dest.routes, signalTable, sp.mps, departSod);

    $("res-dest").textContent = dest.label;
    $("res-depart").textContent = C.formatClock(departSod);
    $("res-speed").textContent = `${C.mpsToKmh(sp.mps).toFixed(1)} km/h (${sourceText(sp)})`;

    // 경고 모음
    const warns = [];
    if (CFG.DISTANCES_ARE_EXAMPLES) {
      warns.push("⚠ config.js 의 거리가 아직 <b>예시 값</b>이에요. 실제 거리를 입력해야 정확해요.");
    }
    if (results.some((r) => r.ok && r.estimated)) {
      warns.push("⚠ 일부 횡단보도는 이 시간대 기록이 없어 가까운 시간대 값을 썼어요 (<b>신호 데이터 추정</b>).");
    }
    $("res-warnings").innerHTML = warns.map((w) => `<div class="notice warn">${w}</div>`).join("");

    const bestIdx = results.findIndex((r) => r.ok);
    $("res-routes").innerHTML = results.map((r, i) => routeCard(r, i === bestIdx)).join("");
  }

  function routeCard(r, isBest) {
    if (!r.ok) {
      return `<div class="card route failed">
        <h3>${esc(r.route.name)}</h3>
        <div class="notice error">계산할 수 없어요: ${esc(r.error)}</div>
      </div>`;
    }
    const crosswalks = r.steps.filter((s) => s.type === "crosswalk").map((s) => esc(s.label)).join(", ");
    const steps = r.steps.map(stepItem).join("");
    return `<div class="card route ${isBest ? "best" : ""}">
      ${isBest ? `<span class="badge-best">가장 빨리 도착</span>` : ""}
      <h3>${esc(r.route.name)} ${r.estimated ? `<span class="tag est">신호 데이터 추정</span>` : ""}</h3>
      <div class="muted small">건너는 횡단보도: ${crosswalks || "없음"}</div>
      <div class="arrive">${C.formatClock(r.arriveSod)} 도착</div>
      <div class="total">총 ${C.formatDuration(r.totalSec)} · 신호 대기 ${C.formatDuration(r.totalWait)}</div>
      <ul class="steps">${steps}</ul>
    </div>`;
  }

  function stepItem(s) {
    if (s.type === "walk") {
      return `<li class="walk">🚶 ${esc(s.label)} · ${Math.round(s.distance)} m · ${C.formatDuration(s.duration)}</li>`;
    }
    // 도착 시 신호 상태 설명 (절대 "뛰어"라고 하지 않음)
    let state;
    if (s.arrivalState.isGreen && !s.missedShortGreen) {
      state = `<span class="tag green">초록불 · 바로 건넘</span>`;
    } else if (s.missedShortGreen) {
      state = `<span class="tag red">초록불 ${Math.floor(s.arrivalState.remaining)}초 남음 · 부족해서 다음 신호</span>`;
    } else {
      state = `<span class="tag red">빨간불</span>`;
    }
    const waitCls = s.wait < 0.5 ? "wait-0" : "wait-pos";
    return `<li>
      <div class="xw-name">🚦 ${esc(s.label)} <span class="muted small">(${esc(s.crosswalkId)} ${esc(s.direction)})</span>
        ${s.estimated ? `<span class="tag est">신호 데이터 추정</span>` : ""}</div>
      <div class="kv"><span>도착 예상</span><b>${C.formatClock(s.arrive)}</b></div>
      <div class="kv"><span>도착 시 신호</span>${state}</div>
      <div class="kv"><span>신호 대기</span><span class="${waitCls}">${C.formatDuration(s.wait)}</span></div>
      <div class="kv"><span>건너기 시작</span><b>${C.formatClock(s.crossStart)}</b></div>
      <div class="kv muted small"><span>건너는 데 ${C.formatDuration(s.crossSec)} (${s.length} m)</span></div>
    </li>`;
  }

  // ───────────────────────── 공통 버튼 / 시작 ─────────────────────────
  $("btn-back").addEventListener("click", () => {
    if (gps.watchId !== null) stopGpsWatch();
    show("home");
  });
  $("btn-open-settings").addEventListener("click", () => show("settings"));

  async function loadSignalTable() {
    try {
      // 캐시 때문에 교체한 신호표가 안 보이는 일을 막기 위해 no-cache
      const res = await fetch(CFG.signalTableUrl, { cache: "no-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      signalTable = await res.json();
      $("data-info").textContent =
        `신호 데이터: ${signalTable.source || "출처 미상"}${signalTable.day_type ? " · " + signalTable.day_type : ""}`;
    } catch (e) {
      showMsg($("global-msg"),
        `신호표(${CFG.signalTableUrl})를 불러오지 못했어요. 파일을 직접 열었다면 웹 서버(https)로 열어 주세요. (${e.message})`,
        "error");
    }
  }

  renderDestinations();
  renderGpsList();
  show(loadSpeed() ? "home" : "settings");
  loadSignalTable();
})();
