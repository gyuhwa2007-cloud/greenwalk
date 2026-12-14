/*
 * 이 파일이 하는 일: 실시간 신호 요청(/api/signal)과 신호표(signal_table.json) 불러오기
 *  - 앱을 열 때는 부르지 않음. "출발하기"(또는 "다시 계산")에 경로 교차로 5곳을 한 번, 안내 모드에선 다음 교차로만
 *  - 하루 900회 한도 안에서, 안내 중 제자리면 쉼
 *  - 받은 값으로 기준점을 갱신하고, 교차로·방향별 신호 모델 모음을 만듦. ui.js 가 만든 window.GreenWalkApp 을 씀
 */
(function () {
  "use strict";

  const A = window.GreenWalkApp;
  const { C, CFG, S, $, showMsg, CW_KEYS } = A;
  const USAGE_KEY = "greenwalk.apiCalls"; // { date: "YYYY-MM-DD"(KST), count } — 오늘 T-Data 호출 수
  const IDS = [...new Set(CW_KEYS.map((k) => Number(CFG.crosswalks[k].crosswalk_id)))].sort((a, b) => a - b);

  // ── 오늘 호출 수 (localStorage, KST 날짜별) ──
  function loadUsage() {
    try { return JSON.parse(localStorage.getItem(USAGE_KEY)); } catch { return null; }
  }
  function usageToday() {
    return C.countForDate(loadUsage(), C.kstDateString(Date.now()));
  }
  function addUsage(n) {
    localStorage.setItem(USAGE_KEY, JSON.stringify(C.addCallCount(loadUsage(), C.kstDateString(Date.now()), n)));
  }
  function setUsageToStop() {
    const today = usageToday();
    if (today < CFG.DAILY_CALL_STOP) addUsage(CFG.DAILY_CALL_STOP - today);
  }

  /**
   * 안내 모드의 자동 호출 (T-Data 호출 횟수 줄이기):
   *  - 첫 화면·경로 카드 화면·설정·백그라운드에서는 자동으로 부르지 않음 (경로 카드는 "출발하기"·"다시 계산" 때 한 번씩만)
   *  - 안내 모드에서만, 다음 횡단보도 교차로 하나(S.poll.ids)를
   *    기본 10초, 이어서 계산이 3번 연속 맞으면 60초 (틀리면 다시 10초) 간격으로
   *  - 오늘 호출 수가 900회를 넘게 되면 그날은 그만 (이어서 계산 / 예상값만)
   *  - GPS 로 5분 동안 30m 안에만 있었으면 쉼, 다시 움직이면 다시 시작
   *  - 화면이 오래 꺼졌다 켜져도 다음 교차로만 (간격이 지났으면 바로 한 번)
   */
  function maybePoll() {
    const now = Date.now();
    S.poll.idle = C.isStationary(S.samples, now, { windowMs: CFG.IDLE_WINDOW_MS, radiusM: CFG.IDLE_RADIUS_M });
    if (S.phase !== "guide") return;
    const ids = S.poll.ids.filter((id) => now >= (S.poll.nextDue[id] || 0));
    S.poll.quotaBlocked = !C.canCallApi(usageToday(), Math.max(1, ids.length || S.poll.ids.length), CFG.DAILY_CALL_STOP);
    if (document.hidden || $("screen-main").hidden || S.poll.inflight) return;
    if (!ids.length || S.poll.quotaBlocked || S.poll.idle) return;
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

  /** 신호표의 주기·초록 길이 힌트 (기준점 만들기, 감응식 실시간 표시에 씀) */
  function hintFor(id, dir, dayType, sod) {
    return S.table ? C.scheduleHint(S.table, id, dir, dayType, sod) : null;
  }

  /** /api/signal 응답 하나를 관측 기록에 반영: 기준점 만들기/검증, 주기·초록 시간 계산. 쓸 수 있는 방향 수를 돌려줌 */
  function ingestSignal(s, nowMs, nowSod) {
    const dayType = C.dayTypeOf(C.kstDow(nowMs));
    const t = Number.isFinite(s.observedAt) && s.observedAt > 0 ? s.observedAt : nowMs;
    let used = 0;
    for (const [dir, p] of Object.entries(s.peds || {})) {
      if (!(p.state === "green" || p.state === "red")) continue; // 꺼짐·알 수 없음
      used++;
      const k = C.liveKey(s.id, dir);
      const obsSod = nowSod - (nowMs - t) / 1000;
      // 남은 시간 "모름"(36001 등): 상태만 받아 두고 기준점(이어서 계산)에는 쓰지 않음
      if (C.isUnknownRemaining(p.remainingSec)) {
        S.stateObs[k] = { t, state: p.state };
        continue;
      }
      delete S.stateObs[k];
      S.sig[k] = C.updateTrack(S.sig[k], { t, state: p.state, remaining: p.remainingSec },
        hintFor(s.id, dir, dayType, obsSod), { biasSec: CFG.SIGNAL_BIAS_SEC });
    }
    return used;
  }

  /**
   * /api/signal 한 번 부르기 (요청에는 교차로 번호와 비밀 코드만 — 집 위치·GPS 는 절대 넣지 않음)
   * @returns {Promise<boolean>} 실시간 신호를 하나라도 받았으면 true
   *  200 이어도 교차로마다 error 만 왔으면(T-Data 한도·장애) 실패로 봄 → "실시간 연결 안 됨" 표시
   */
  async function pollSignals(ids, opts) {
    const o = opts || {};
    const code = A.loadCode();
    if (!code) { S.api.status = "nocode"; return false; }
    if (S.api.status === "unauthorized" && S.api.badCode === code) return false; // 틀린 코드로 계속 요청하지 않음
    if (!ids || !ids.length) return false;
    if (!C.canCallApi(usageToday(), ids.length, CFG.DAILY_CALL_STOP)) { S.poll.quotaBlocked = true; return false; }
    const t0 = Date.now();
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctl && o.timeoutMs ? setTimeout(() => ctl.abort(), o.timeoutMs) : null;
    try {
      const res = await fetch(`${CFG.signalApiUrl}?ids=${ids.join(",")}`, {
        headers: { "X-Access-Code": code }, cache: "no-store", signal: ctl ? ctl.signal : undefined,
      });
      const t1 = Date.now();
      // 서버가 T-Data 를 부른 응답(200, 502)만 셈: 교차로 1곳 = 1회
      if (res.status === 200 || res.status === 502) addUsage(ids.length);
      if (res.status === 429) { setUsageToStop(); S.poll.quotaBlocked = true; S.api.status = "error"; return false; }
      if (res.status === 401) { S.api.status = "unauthorized"; S.api.badCode = code; return false; }
      if (!res.ok) { S.api.status = "error"; return false; }
      const body = await res.json();
      // 휴대폰 시계가 크게(3초 이상) 틀렸을 때만 서버 시각에 맞춤
      if (Number.isFinite(body.serverNow)) {
        const age = Number(res.headers.get("Age")) || 0;
        const off = body.serverNow + age * 1000 - (t0 + t1) / 2;
        S.clockOffsetMs = Math.abs(off) > 3000 ? off : 0;
      }
      const { nowMs, nowSod } = A.clockNow();
      let used = 0, stale = 0;
      for (const s of body.signals || []) {
        if (!s || s.error || !s.peds) continue;
        // 측정 시각이 5분 넘게 지난 값(T-Data 가 멈춤 등)은 쓰지 않음
        if (C.isStaleObs(s.observedAt, nowMs, CFG.LIVE_STALE_SEC)) { stale++; continue; }
        used += ingestSignal(s, nowMs, nowSod);
      }
      for (const id of ids) S.poll.nextDue[id] = Date.now() + intervalForId(id);
      S.api.status = used > 0 ? "ok" : stale > 0 ? "stale" : "error";
      return used > 0;
    } catch (e) {
      // 서버까지 갔는지 알 수 없으므로 한도 계산에는 보수적으로 셈 (12초 넘겨 끊은 경우 포함)
      addUsage(ids.length);
      S.api.status = "error";
      S.api.lastError = e && e.name === "AbortError" ? "timeout" : String(e && e.message || e);
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** "출발하기"·"다시 계산": 제자리여도 경로 교차로(최대 5곳)를 딱 한 번, 최대 12초(DEPART_TIMEOUT_MS) 기다림 */
  async function departCall() {
    if (S.poll.inflight) return false;
    S.poll.inflight = true;
    try {
      return await pollSignals(IDS.slice(0, 5), { timeoutMs: CFG.DEPART_TIMEOUT_MS });
    } finally {
      S.poll.inflight = false;
    }
  }

  /**
   * 지금 시각 기준 신호 모델 모음 (교차로·방향별, 매초 새로 만듦)
   *  실시간(20초 이내) → 이어서 계산(기준점, 최대 60분·구간 끝까지) → 신호표(요일 종류의 그 시각 구간) → 정보 없음
   *  신호표에 감응식(actuated)으로 표시된 방향은 실시간만 → 없으면 정보 없음
   *  남은 시간 "모름"으로 상태만 받았으면 신호표와 비교: 같으면 신호표("예상"), 다르면 "신호 시간 모름"(?)
   */
  function signalModels(nowMs, nowSod) {
    const dayType = C.dayTypeOf(C.kstDow(nowMs));
    const cache = {};
    function modelFor(id, dir) {
      const k = C.liveKey(id, dir);
      if (k in cache) return cache[k];
      const chain = C.chainFromTrack(S.sig[k], nowMs, nowSod, {
        table: S.table, id, dir, dayType, freshSec: CFG.LIVE_MAX_AGE_SEC, maxSec: CFG.ANCHOR_MAX_SEC,
        liveOnly: C.isActuatedDir(S.table, id, dir), hint: hintFor(id, dir, dayType, nowSod) });
      cache[k] = C.makeSignalModel(S.table, id, dir, { chain, dayType });
      // 남은 시간 없이 상태만 받은 지 20초 안이고 이어서 계산이 없으면: 신호표와 상태가 맞나 확인
      const so = S.stateObs[k];
      if (!chain && so && nowMs - so.t <= CFG.LIVE_MAX_AGE_SEC * 1000) {
        cache[k] = C.stateOnlyModel(cache[k], { state: so.state, sod: nowSod - (nowMs - so.t) / 1000 });
      }
      return cache[k];
    }
    return { modelFor };
  }

  /** 신호표 불러오기 + 설정 화면 맨 아래 "예상 신호 데이터" 설명 */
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

  Object.assign(A, { IDS, usageToday, maybePoll, pollSignals, departCall, signalModels, loadSignalTable });
})();
