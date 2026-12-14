/*
 * 이 파일이 하는 일: 신호 모델 (화면과 분리된 순수 함수, window.GreenWalkCalc 에 붙음)
 *  - 시각 t 의 신호: 실시간 → 실시간 기준점으로 이어서 계산 → 신호표 v3 구간 예측 → 정보 없음
 *  - 실시간 관측으로 기준점 잡기·검증, 언제 건너기 시작하는지 계산, 하루 호출 한도 세기
 */
(function (root) {
  "use strict";
  const C = (root.GreenWalkCalc = root.GreenWalkCalc || {});

  // 모든 시각은 "하루 중 초(sod, KST)" 숫자. 자정을 넘기면 86400 이상이 될 수 있음
  const DAY = 86400;
  const KST_OFFSET_SEC = 9 * 3600; // 한국은 서머타임이 없어 항상 UTC+9
  const DOW = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const DEFAULT_PARAMS = { cycle_sec: 150, green_sec: 30, phase_sec: 0 }; // 아무 정보도 없을 때 대기 어림용

  /** 음수에도 안전한 나머지 연산 (결과는 항상 0 이상 b 미만) */
  function mod(a, b) {
    return ((a % b) + b) % b;
  }

  function median(a) {
    const s = a.slice().sort((x, y) => x - y);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  /** Date → KST 하루 중 초 (소수점 포함) */
  function kstSecondsOfDay(date) {
    return mod(date.getTime() / 1000 + KST_OFFSET_SEC, DAY);
  }

  /** 시각(ms) → KST 요일 "sun".."sat" */
  function kstDow(ms) {
    return DOW[new Date(ms + KST_OFFSET_SEC * 1000).getUTCDay()];
  }

  /** 요일 → 신호표 요일 종류: 월~금 "weekday", 토 "saturday", 일 "sunday" (공휴일은 따로 판단하지 않음) */
  function dayTypeOf(dow) {
    if (dow === "sat") return "saturday";
    if (dow === "sun") return "sunday";
    return "weekday";
  }

  /** 시각(ms) → KST 날짜 "YYYY-MM-DD" (하루 호출 한도는 날짜별로 셈) */
  function kstDateString(ms) {
    return new Date(ms + KST_OFFSET_SEC * 1000).toISOString().slice(0, 10);
  }

  // ───────────────────────── 신호표 v3 ─────────────────────────
  // crosswalks[].directions[DIR] = { actuated, schedules: { weekday|saturday|sunday: [구간…] } }
  // 구간 = { from, to, from_sec, to_sec, cycle_sec, phase_sec, green_sec } — from_sec ≤ 하루 중 초 < to_sec 일 때 씀

  /** 신호표의 방향 하나 (없으면 null) */
  function scheduleDirection(table, crosswalkId, direction) {
    const cw = ((table && table.crosswalks) || []).find((c) => String(c.id) === String(crosswalkId));
    const d = cw && cw.directions && cw.directions[direction];
    return d && d.schedules ? d : null;
  }

  /** 신호표에 감응식(actuated: true)으로 표시된 방향인지 → 신호표 예측·이어서 계산을 쓰지 않음 */
  function isActuatedDir(table, crosswalkId, direction) {
    const d = scheduleDirection(table, crosswalkId, direction);
    return !!(d && d.actuated);
  }

  /** 구간 → 신호 값. green_sec 가 null 이면 그 방향 모든 구간 green_sec 의 중앙값 */
  function segmentParams(d, seg) {
    let green = seg.green_sec;
    if (!Number.isFinite(green)) {
      const g = [];
      for (const list of Object.values(d.schedules || {})) {
        for (const x of list || []) if (Number.isFinite(x.green_sec)) g.push(x.green_sec);
      }
      green = g.length ? median(g) : null;
    }
    return { cycle_sec: seg.cycle_sec, green_sec: green, phase_sec: seg.phase_sec };
  }

  /**
   * 시각 t(하루 중 초, 하루를 넘어도 됨)가 든 구간.
   * @returns {{params, fromSod, untilSod, greenFilled}} — fromSod/untilSod 는 t 와 같은 기준의 초. 어느 구간에도 안 들면 null
   */
  function scheduleSegment(table, crosswalkId, direction, dayType, t) {
    const d = scheduleDirection(table, crosswalkId, direction);
    const list = d && d.schedules[dayType];
    if (!Array.isArray(list)) return null;
    const tm = mod(t, DAY);
    const base = t - tm;
    const seg = list.find((x) => x.from_sec <= tm && tm < x.to_sec);
    if (!seg || !Number.isFinite(seg.cycle_sec) || !Number.isFinite(seg.phase_sec)) return null;
    const params = segmentParams(d, seg);
    if (!Number.isFinite(params.green_sec)) return null;
    return { params, fromSod: base + seg.from_sec, untilSod: base + seg.to_sec, greenFilled: !Number.isFinite(seg.green_sec),
      filled: seg.filled || null }; // filled: 관측 구간이 아니라 앞뒤 구간으로 채운 "추정" (same / split)
  }

  /** t 이후(초과) 같은 날 처음 시작하는 구간의 시작 시각 (없으면 null) */
  function nextSegmentStart(table, crosswalkId, direction, dayType, t) {
    const d = scheduleDirection(table, crosswalkId, direction);
    const list = (d && d.schedules[dayType]) || [];
    const tm = mod(t, DAY);
    let best = null;
    for (const x of list) if (x.from_sec > tm && (best === null || x.from_sec < best)) best = x.from_sec;
    return best === null ? null : t - tm + best;
  }

  /**
   * 신호 값이 바뀌는 다음 시각: sod 가 든 구간의 끝(to_sec), 구간 밖이면 다음 구간 시작. 둘 다 없으면 null
   * (이어서 계산도 여기서 끊음)
   */
  function segmentEndAfter(table, crosswalkId, direction, dayType, sod) {
    const seg = scheduleSegment(table, crosswalkId, direction, dayType, sod);
    if (seg) return seg.untilSod;
    return nextSegmentStart(table, crosswalkId, direction, dayType, sod);
  }

  /**
   * 주기·초록 길이 "힌트"(실시간 기준점 만들 때 놓친 주기 수 맞추기, 정보 없음일 때 대기 어림).
   * 그 시각 구간 → 없으면 같은 요일 종류에서 시간이 가장 가까운 구간 → 다른 요일 종류.
   * 감응식 방향이어도 돌려줌(예측이 아니라 힌트라서). 하나도 없으면 null
   */
  function scheduleHint(table, crosswalkId, direction, dayType, t) {
    const seg = scheduleSegment(table, crosswalkId, direction, dayType, t);
    if (seg) return seg.params;
    const d = scheduleDirection(table, crosswalkId, direction);
    if (!d) return null;
    const tm = mod(t, DAY);
    const types = [dayType].concat(["weekday", "saturday", "sunday"].filter((x) => x !== dayType));
    for (const ty of types) {
      let best = null;
      for (const x of d.schedules[ty] || []) {
        const dist = Math.min(Math.abs(tm - x.from_sec), Math.abs(tm - (x.to_sec - 1)));
        if (!best || dist < best.dist) best = { x, dist };
      }
      if (best) return segmentParams(d, best.x);
    }
    return null;
  }

  // ───────────────────────── 신호 상태 · 대기 ─────────────────────────

  /**
   * 신호 값(cycle/green/phase)으로 시각 t 의 신호 상태.
   * (sod - phase_sec) % cycle_sec == 0 인 순간 초록불이 켜져 green_sec 동안 유지.
   * @returns {{isGreen, remaining, nextGreenStart}} remaining: 초록불 남은 초(아니면 0), nextGreenStart: t 이후 다음 초록 시작
   */
  function signalStateAt(params, t) {
    const sinceStart = mod(t - params.phase_sec, params.cycle_sec);
    const isGreen = sinceStart < params.green_sec;
    return {
      isGreen,
      remaining: isGreen ? params.green_sec - sinceStart : 0,
      nextGreenStart: t - sinceStart + params.cycle_sec,
    };
  }

  /** 신호 정보가 없을 때 아무 때나 도착하면 평균 몇 초 기다리는지: (빨간불 길이)² ÷ (2 × 주기) */
  function expectedWait(params) {
    const red = Math.max(0, params.cycle_sec - params.green_sec);
    return (red * red) / (2 * params.cycle_sec);
  }

  /** 신호 정보가 없을 때 "최악" 대기 = 주기 − 초록 (모르면 150 − 30 = 120초). 경로 비교에만 씀 */
  function worstWait(params) {
    const p = params && Number.isFinite(params.cycle_sec) && Number.isFinite(params.green_sec) ? params : DEFAULT_PARAMS;
    return Math.max(0, p.cycle_sec - p.green_sec);
  }

  /**
   * 횡단보도 하나의 "신호 모델": 시각 t 에 어떤 신호 값을 쓸지 정합니다. 화면의 카운트다운도 이 모델로 계산.
   *  1. opts.chain: 실시간 기준점으로 이어서 계산 (source "live" = 20초 이내 관측, "chain" = 이어서 계산)
   *  2. 신호표에 감응식(actuated: true) 표시 → 정보 없음
   *  3. 신호표 v3: 요일 종류(opts.dayType 또는 opts.dow, 기본 평일)의 from_sec ≤ t < to_sec 구간 (source "table")
   *  4. 그 밖(어느 구간에도 안 듦) → source "none": 남은 초를 보여 주지 않고, 경로 계산은 대기를 어림만 함
   * @returns {{ paramsAt(t), stateAt(t) }}
   */
  function makeSignalModel(table, crosswalkId, direction, opts) {
    const o = opts || {};
    const chain = o.chain && o.chain.params ? o.chain : null;
    const dayType = o.dayType || dayTypeOf(o.dow);
    const actuated = isActuatedDir(table, crosswalkId, direction);
    const fallback = scheduleHint(table, crosswalkId, direction, dayType, 0) || DEFAULT_PARAMS;

    function paramsAt(t) {
      if (chain && t >= chain.fromSod - 1 && t < chain.untilSod) {
        return { params: chain.params, source: chain.fresh ? "live" : "chain", baseAgeSec: chain.ageSec, until: chain.untilSod };
      }
      // 구간이 바뀌는 시각(지금 구간 끝 또는 다음 구간 시작), 이어서 계산이 시작되는 시각에 다시 계산
      const seg = scheduleSegment(table, crosswalkId, direction, dayType, t);
      const edge = seg ? seg.untilSod : nextSegmentStart(table, crosswalkId, direction, dayType, t);
      let until = edge !== null && edge > t ? edge : Infinity;
      if (chain && t < chain.fromSod - 1) until = Math.min(until, chain.fromSod - 1);
      if (actuated || !seg) return { params: (seg && seg.params) || fallback, source: "none", until };
      return { params: seg.params, source: "table", until, filled: seg.filled };
    }

    function stateAt(t) {
      const p = paramsAt(t);
      return Object.assign(signalStateAt(p.params, t), {
        source: p.source, baseAgeSec: p.baseAgeSec, reliable: p.source !== "none",
        estimate: p.source === "table" && !!p.filled,   // 신호표의 채운 구간 → 화면에 "추정"
      });
    }

    return { paramsAt, stateAt };
  }

  /** 실시간 남은 시간이 "모름"인지: 없음, 또는 300초 이상 (J2735 36001 = 모름, 0.1초 단위 3000 이상) */
  function isUnknownRemaining(sec) {
    return sec === null || sec === undefined || !Number.isFinite(Number(sec)) || Number(sec) >= 300;
  }

  /**
   * 남은 시간 없이 상태(초록/빨강)만 받았을 때의 신호 모델.
   * 이때도 신호는 평소 박자대로 돌고 남은 숫자만 안 보내는 것(1091 13일치: 초록 시작이 신호표와 1초 안 89%)이라
   *  - 그 시각 신호표 예측 상태 == 받은 상태 → 신호표 예측을 그대로 (stateCheck "match", 화면에 작게 "예상")
   *  - 다르거나 신호표 구간이 없음 → "신호 시간 모름": source "none" (경로는 최악 대기), 알약은 받은 색 + "?"
   * base: makeSignalModel(...) (이어서 계산 없이), obs: { state: "green"|"red", sod: 받은 시각(하루 중 초) }
   * 남은 시간을 모르는 값은 기준점(이어서 계산)에 쓰지 않음
   */
  function stateOnlyModel(base, obs) {
    const pred = base.stateAt(obs.sod);
    const match = pred.source === "table" && (pred.isGreen ? "green" : "red") === obs.state;
    if (match) return { paramsAt: base.paramsAt, stateAt: base.stateAt, stateCheck: "match" };
    return {
      stateCheck: "mismatch", obsState: obs.state,
      paramsAt: (t) => Object.assign({}, base.paramsAt(t), { source: "none", unknownTime: true }),
      stateAt: (t) => Object.assign(base.stateAt(t), { source: "none", reliable: false, unknownTime: true }),
    };
  }

  /**
   * 모델로 "언제 건너기 시작하는지" 계산합니다.
   * 규칙: 초록불이고 남은 초록불 ≥ need(건너는 시간 + 여유) 이면 바로 건넘.
   *       아니면 다음 초록불까지 기다림. (뛰어서 건너는 경우는 없음 → 놓친 것으로 처리)
   * 신호 값이 바뀌는 경계(구간 끝, 이어서 계산 끝)를 넘으면 새 값으로 다시 계산합니다.
   * 신호 정보가 없는 구간(source "none")에 닿으면 평균 대기로 어림하고 unreliable 로 표시합니다.
   * opts.worst = true 면 평균 대신 최악 대기(주기 − 초록)로 어림합니다(경로 비교용).
   */
  function crossingWithModel(model, arriveSod, need, opts) {
    const worst = !!(opts && opts.worst);
    let t = arriveSod;
    let arrivalState = null;

    for (let i = 0; i < 500; i++) {
      const p = model.paramsAt(t);
      if (p.source === "none") {
        const w = worst ? worstWait(p.params) : expectedWait(p.params);
        return {
          ok: true, crossStart: t + w, wait: t + w - arriveSod, source: "none", unreliable: true,
          unknownTime: !!p.unknownTime,   // 상태만 받고 신호표와 달라 "신호 시간 모름"
          arrivalState: arrivalState || { isGreen: false, remaining: 0, nextGreenStart: t + w },
          missedShortGreen: false,
        };
      }
      const st = signalStateAt(p.params, t);
      if (!arrivalState) arrivalState = st;
      if (st.isGreen && st.remaining + 1e-9 >= need) {
        return {
          ok: true, crossStart: t, wait: t - arriveSod,
          source: p.source,          // 건너는 순간 쓴 정보: live / chain / table
          estimate: p.source === "table" && !!p.filled, // 신호표의 채운(추정) 구간
          unreliable: false,
          arrivalState,
          // 도착 때 초록불이었지만 남은 시간이 모자라 보낸 경우
          missedShortGreen: arrivalState.isGreen && arrivalState.remaining + 1e-9 < need,
        };
      }
      // 다음 후보 시각: 다음 초록불 시작 또는 신호 값이 바뀌는 경계 중 이른 쪽
      const next = Math.min(st.nextGreenStart, p.until);
      t = next > t ? next : st.nextGreenStart;
    }
    return { ok: false, error: "초록불 시간이 짧아 건널 수 없습니다(속도 또는 횡단보도 길이 확인)." };
  }

  // ───────────────────────── 실시간 기준점으로 이어서 계산 ─────────────────────────
  /*
   * 관측 obs = { t: 관측 시각 ms, state: "green"|"red", remaining: 초 }
   *  - 빨간불 → "초록 시작" 시각 = t + remaining
   *  - 초록불 → "초록 끝"   시각 = t + remaining
   * 초록 시작을 두 번 이상 보면 그 간격으로 실제 주기를, 시작·끝 쌍으로 실제 초록 시간을 계산합니다.
   * 기준점(anchor) = { ref: 초록 시작 ms, cycle, green, createdAt, lastConfirmedAt }
   * 새 관측이 기준점 예측과 2초 이내면 유지(연속 검증 수 +1), 넘으면 버리고 새로 잡습니다.
   */
  const ANCHOR_TOL_SEC = 2;
  const ANCHOR_MAX_SEC = 3600;              // 마지막 확인 뒤 최대 60분까지만 이어서 계산
  const TRACK_KEEP_MS = 60 * 60 * 1000;     // 관측한 시작·끝 시각은 60분치만 보관

  /** 실시간 값·관측 기록의 키 ("1179:ET") */
  function liveKey(id, dir) { return `${id}:${dir}`; }
  /** 실시간 응답이 너무 오래됨(observedAt 이 nowMs 보다 maxSec 넘게 이전) → 버림. observedAt 이 없으면 오래된 것으로 보지 않음 */
  function isStaleObs(observedAt, nowMs, maxSec) {
    return Number.isFinite(observedAt) && observedAt > 0 && nowMs - observedAt > (maxSec || 300) * 1000;
  }

  /**
   * 관측 → 사건 { kind: "start"|"end", at: ms }
   * biasSec: 실시간 남은 시간은 실제보다 약 0.7초 일찍 0이 되므로 사건 시각에 이만큼 더함 (config SIGNAL_BIAS_SEC)
   */
  function obsEvent(obs, biasSec) {
    return { kind: obs.state === "green" ? "end" : "start",
      at: obs.t + (obs.remaining + (biasSec || 0)) * 1000 };
  }

  /** 사건 시각 목록에 추가 (2초 안의 같은 사건은 하나로, 60분 지난 것은 버림) */
  function addEventTime(list, at, nowMs) {
    const out = (list || []).filter((x) => x >= nowMs - TRACK_KEEP_MS &&
      Math.abs(x - at) > ANCHOR_TOL_SEC * 1000);
    out.push(at);
    return out.sort((a, b) => a - b);
  }

  /** 관측한 초록 시작 시각들로 실제 주기 계산. 간격이 주기의 몇 배인지(놓친 주기)는 hintSec(신호표 주기)로 나눠 맞춤 */
  function estimateCycle(starts, hintSec) {
    const iv = [];
    for (let i = 1; i < starts.length; i++) {
      const d = (starts[i] - starts[i - 1]) / 1000;
      if (d >= 20) iv.push(d);
    }
    if (!iv.length) return { cycle: hintSec || null, measured: false };
    const base = hintSec || Math.min(...iv);
    return { cycle: median(iv.map((d) => d / Math.max(1, Math.round(d / base)))), measured: true };
  }

  /** 초록 끝 시각과 바로 앞 초록 시작 시각의 차이 = 실제 초록 시간 (없으면 hintSec) */
  function estimateGreen(starts, ends, cycleSec, hintSec) {
    const g = [];
    for (const e of ends || []) {
      let s = null;
      for (const x of starts || []) if (x < e) s = x;
      if (s !== null) {
        const d = (e - s) / 1000;
        if (d > 0 && d < cycleSec) g.push(d);
      }
    }
    return g.length ? { green: median(g), measured: true } : { green: hintSec || null, measured: false };
  }

  /** 관측한 사건이 기준점의 같은 종류 사건(초록 시작/끝)과 몇 초 어긋나는지 (가장 가까운 주기 기준) */
  function anchorDiffSec(anchor, ev) {
    const c = anchor.cycle * 1000;
    const offset = ev.kind === "start" ? 0 : anchor.green * 1000;
    const r = mod(ev.at - anchor.ref - offset, c);
    return (r > c / 2 ? r - c : r) / 1000;
  }

  /**
   * 교차로·방향 하나의 관측 기록(track)에 새 관측을 반영합니다.
   * base: 신호표의 주기/초록 길이 힌트 { cycle_sec, green_sec } (없어도 됨)
   * opts.biasSec: 초록 시작/끝 시각 보정(초, 기본 0)
   * @returns 새 track { starts, ends, anchor, streak, lastResult: "created"|"kept"|"reset", lastDiffSec, ... }
   */
  function updateTrack(track, obs, base, opts) {
    const tr = track ? { ...track } : { starts: [], ends: [], anchor: null, streak: 0 };
    const now = obs.t;
    if (tr.lastObsAt && now <= tr.lastObsAt) return tr; // 같은(또는 더 오래된) 관측은 새 정보가 아님
    const ev = obsEvent(obs, opts && opts.biasSec);
    let result = "created";
    let diff = null;
    if (tr.anchor && ev.kind === "end" && !tr.greenMeasured) {
      // 초록 시간을 아직 못 쟀으면(신호표 값을 빌려 씀) 초록 끝은 검증이 아니라 "초록 시간 재기"에 씀:
      // 기준점의 초록 시작 뒤 5초~(주기-5초) 사이에 끝났으면 맞는 것으로 봄
      const since = mod(ev.at - tr.anchor.ref, tr.anchor.cycle * 1000) / 1000;
      diff = since - tr.anchor.green;
      result = since >= 5 && since <= tr.anchor.cycle - 5 ? "kept" : "reset";
    } else if (tr.anchor) {
      diff = anchorDiffSec(tr.anchor, ev);
      result = Math.abs(diff) <= ANCHOR_TOL_SEC ? "kept" : "reset";
    }
    if (result === "reset") {
      // 어긋나면 기준점과 그동안의 관측을 버리고 새로 잡음
      tr.starts = [];
      tr.ends = [];
    }
    if (ev.kind === "start") tr.starts = addEventTime(tr.starts, ev.at, now);
    else tr.ends = addEventTime(tr.ends, ev.at, now);

    const est = estimateCycle(tr.starts, base && base.cycle_sec);
    const cycle = est.cycle;
    const g = cycle ? estimateGreen(tr.starts, tr.ends, cycle, base && base.green_sec)
      : { green: null, measured: false };
    tr.cycleMeasured = est.measured;
    tr.greenMeasured = g.measured;

    if (result === "kept") {
      tr.anchor = { ...tr.anchor, cycle: cycle || tr.anchor.cycle, green: g.green || tr.anchor.green,
        lastConfirmedAt: now };
      tr.streak = (tr.streak || 0) + 1;
    } else {
      let ref = null;
      if (cycle && g.green) ref = ev.kind === "start" ? ev.at : ev.at - g.green * 1000;
      tr.anchor = ref !== null
        ? { ref, cycle, green: g.green, createdAt: now, lastConfirmedAt: now } : null;
      tr.streak = 0;
    }
    tr.lastResult = result;
    tr.lastDiffSec = diff;
    tr.lastObsAt = now;
    tr.lastEvent = ev; // 감응식은 이 마지막 관측만 "실시간"으로 씀
    return tr;
  }

  /** 시각(ms) → 같은 날 기준 하루 중 초 (nowMs 가 nowSod 일 때) */
  const msToSod = (ms, nowMs, nowSod) => nowSod + (ms - nowMs) / 1000;

  /**
   * 감응식: 마지막 관측 하나만 "실시간"으로 씀 (freshSec 이 지나면 null → 정보 없음, 이어서 계산 안 함)
   *  초록 관측 → 초록 끝까지, 빨강 관측 → 초록 시작 직후(1초)까지 유효
   */
  function liveOnlyChain(track, nowMs, nowSod, c) {
    const ev = track && track.lastEvent;
    if (!ev || !track.lastObsAt) return null;
    const ageSec = Math.max(0, (nowMs - track.lastObsAt) / 1000);
    if (ageSec > (c.freshSec || 20)) return null;
    const obsSod = msToSod(track.lastObsAt, nowMs, nowSod);
    const evSod = msToSod(ev.at, nowMs, nowSod);
    const hint = c.hint || DEFAULT_PARAMS;
    const span = Math.max(0, evSod - obsSod);
    let green = hint.green_sec;
    let start;
    if (ev.kind === "end") {
      green = Math.max(green, span + 1);
      start = evSod - green;
    } else {
      start = evSod;
    }
    const cycle = Math.max(hint.cycle_sec, green + span + 2);
    const until = ev.kind === "end" ? evSod : evSod + 1;
    if (until <= nowSod) return null;
    return {
      params: { cycle_sec: cycle, green_sec: green, phase_sec: mod(start, cycle) },
      fromSod: obsSod - 1, untilSod: until, ageSec, fresh: true, liveOnly: true,
    };
  }

  /**
   * track 의 기준점 → 신호 모델용 chain (sod 단위).
   * 유효: 마지막 확인 뒤 60분까지, 그리고 마지막 확인 시각이 든 신호표 구간의 끝(to_sec)에서 끊음.
   * 감응식(ctx.liveOnly, 신호표 actuated)이면 이어서 계산하지 않고 20초 이내 마지막 관측만 씀.
   * ctx = { table, id, dir, dayType, freshSec, maxSec, liveOnly, hint }
   * fresh: 마지막 관측이 freshSec(20초) 이내 → "실시간", 아니면 "이어서 계산"
   */
  function chainFromTrack(track, nowMs, nowSod, ctx) {
    const c = ctx || {};
    if (track && c.liveOnly) return liveOnlyChain(track, nowMs, nowSod, c);
    // 기준점을 아직 못 잡았어도(주기·초록 힌트 부족) 방금 받은 실시간 값은 "실시간"으로 보여 줌
    if (track && !track.anchor) return liveOnlyChain(track, nowMs, nowSod, c);
    if (!track || !track.anchor) return null;
    const a = track.anchor;
    const confirmedSod = msToSod(a.lastConfirmedAt, nowMs, nowSod);
    let until = confirmedSod + (c.maxSec || ANCHOR_MAX_SEC);
    if (c.table) {
      const cut = segmentEndAfter(c.table, c.id, c.dir, c.dayType || "weekday", confirmedSod);
      if (cut !== null) until = Math.min(until, cut);
    }
    if (until <= nowSod) return null;
    const ageSec = Math.max(0, (nowMs - a.lastConfirmedAt) / 1000);
    return {
      params: { cycle_sec: a.cycle, green_sec: a.green, phase_sec: mod(msToSod(a.ref, nowMs, nowSod), a.cycle) },
      fromSod: msToSod(a.createdAt, nowMs, nowSod) - a.cycle,
      untilSod: until,
      ageSec,
      fresh: ageSec <= (c.freshSec || 20),
    };
  }

  // ───────────────────────── 실시간 요청 간격 · 하루 호출 한도 ─────────────────────────

  /** 교차로 하나의 다음 확인 간격: 확인할 방향이 모두 3번 연속 맞았으면 60초, 아니면 10초 */
  function pollIntervalFor(streaks, opts) {
    const o = opts || {};
    const need = o.streakNeeded || 3;
    const ok = streaks.length > 0 && streaks.every((s) => s >= need);
    return ok ? (o.slowMs || 60000) : (o.fastMs || 10000);
  }

  /** 저장된 기록 { date, count } 에서 그 날짜의 호출 수 (날짜가 다르면 0) */
  function countForDate(record, dateStr) {
    return record && record.date === dateStr && Number.isFinite(record.count) ? record.count : 0;
  }

  /** 호출 수 더하기 (날짜가 바뀌었으면 0부터) → 새 기록 */
  function addCallCount(record, dateStr, n) {
    return { date: dateStr, count: countForDate(record, dateStr) + n };
  }

  /** 이번에 n 번 더 불러도 되는지: 더한 값이 stop(900)을 넘으면 안 됨 */
  function canCallApi(count, n, stop) {
    return count + n <= stop;
  }

  Object.assign(C, {
    mod, kstSecondsOfDay, kstDow, dayTypeOf, kstDateString,
    scheduleDirection, isActuatedDir, scheduleSegment, nextSegmentStart, segmentEndAfter, scheduleHint,
    signalStateAt, expectedWait, worstWait, makeSignalModel, crossingWithModel, isUnknownRemaining, stateOnlyModel,
    liveKey, isStaleObs, obsEvent, estimateCycle, updateTrack, chainFromTrack,
    pollIntervalFor, countForDate, addCallCount, canCallApi,
  });
})(typeof window !== "undefined" ? window : globalThis);
