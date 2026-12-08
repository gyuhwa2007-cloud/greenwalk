/*
 * 이 파일이 하는 일: 실시간 신호 요청(/api/signal)과 신호표(signal_table.json) 불러오기
 *  - 필요한 교차로만, 하루 900회 한도 안에서, 제자리면 쉬고, 걷는 중엔 다음 교차로만 부름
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
   * 호출 조건 (T-Data 호출 횟수 줄이기):
   *  - 결과·안내 화면(메인)이 보이고 휴대폰 화면이 켜져 있을 때만 (설정 화면·백그라운드에서는 안 부름)
   *  - 앱을 열 때(또는 10분 넘게 꺼져 있다 다시 볼 때) 경로의 모든 교차로를 한 번 불러 기준점을 먼저 잡음
   *  - 그다음엔 필요한 교차로만(S.poll.ids, route.js signalIdsToPoll): 걷는 중엔 다음 횡단보도 교차로 하나, 아니면 최대 5곳
   *  - 교차로마다 간격: 기본 10초, 이어서 계산이 3번 연속 맞은 교차로는 60초 (틀리면 다시 10초)
   *  - 오늘 호출 수가 900회를 넘게 되면 그날은 그만 (이어서 계산 / 예상값만)
   *  - GPS 로 5분 동안 30m 안에만 있었으면 쉼, 다시 움직이면 다시 시작
   */
  function maybePoll() {
    const now = Date.now();
    S.poll.idle = C.isStationary(S.samples, now, { windowMs: CFG.IDLE_WINDOW_MS, radiusM: CFG.IDLE_RADIUS_M });
    const ids = S.poll.bootstrap ? IDS.slice() : S.poll.ids.filter((id) => now >= (S.poll.nextDue[id] || 0));
    S.poll.quotaBlocked = !C.canCallApi(usageToday(), Math.max(1, ids.length || S.poll.ids.length), CFG.DAILY_CALL_STOP);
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

  /** 신호표의 주기·초록 길이 힌트 (기준점 만들기, 감응식 실시간 표시에 씀) */
  function hintFor(id, dir, dayType, sod) {
    return S.table ? C.scheduleHint(S.table, id, dir, dayType, sod) : null;
  }

  /** /api/signal 응답 하나를 관측 기록에 반영: 기준점 만들기/검증, 주기·초록 시간 계산 */
  function ingestSignal(s, nowMs, nowSod) {
    const dayType = C.dayTypeOf(C.kstDow(nowMs));
    const t = Number.isFinite(s.observedAt) && s.observedAt > 0 ? s.observedAt : nowMs;
    for (const [dir, p] of Object.entries(s.peds || {})) {
      if (!((p.state === "green" || p.state === "red") && p.remainingSec != null)) continue; // 꺼짐·알 수 없음
      const k = C.liveKey(s.id, dir);
      const obsSod = nowSod - (nowMs - t) / 1000;
      S.sig[k] = C.updateTrack(S.sig[k], { t, state: p.state, remaining: p.remainingSec },
        hintFor(s.id, dir, dayType, obsSod), { biasSec: CFG.SIGNAL_BIAS_SEC });
    }
  }

  async function pollSignals(ids) {
    const code = A.loadCode();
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
      const { nowMs, nowSod } = A.clockNow();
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
   *  실시간(20초 이내) → 이어서 계산(기준점, 최대 60분·구간 끝까지) → 신호표(요일 종류의 그 시각 구간) → 정보 없음
   *  신호표에 감응식(actuated)으로 표시된 방향은 실시간만 → 없으면 정보 없음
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

  Object.assign(A, { IDS, usageToday, maybePoll, pollSignals, signalModels, loadSignalTable });
})();
