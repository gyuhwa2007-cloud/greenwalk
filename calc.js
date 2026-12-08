/*
 * GreenWalk 계산 로직 (화면과 분리된 순수 함수들)
 *
 * - 모든 시각은 "하루 중 초(sod, seconds of day, KST)" 숫자로 다룹니다.
 *   자정을 넘기면 86400 이상이 될 수 있고, 시간대(시) 조회 때만 24시간으로 감습니다.
 * - 속도는 m/s 입니다.
 * - 이 파일은 "뛰세요" 같은 안내를 절대 만들지 않습니다. 뛰는 속도 개념 자체가 없습니다.
 * - test.html(→ test/tests.js) 에서 이 함수들을 직접 테스트합니다.
 */
(function (root) {
  "use strict";

  const DAY = 86400;
  const KST_OFFSET_SEC = 9 * 3600; // 한국은 서머타임이 없어 항상 UTC+9
  const LIVE_HORIZON_SEC = 600;    // 실시간 값으로 맞춘 신호 위상을 믿는 시간(이후는 신호표)

  /** 음수에도 안전한 나머지 연산 (결과는 항상 0 이상 b 미만) */
  function mod(a, b) {
    return ((a % b) + b) % b;
  }

  /** Date → KST 하루 중 초 (소수점 포함) */
  function kstSecondsOfDay(date) {
    return mod(date.getTime() / 1000 + KST_OFFSET_SEC, DAY);
  }

  /** sod → 시간대(0~23) */
  function hourOf(sod) {
    return Math.floor(mod(sod, DAY) / 3600);
  }

  /** sod → "HH:MM:SS" (반올림) */
  function formatClock(sod) {
    const s = Math.round(mod(sod, DAY));
    const h = Math.floor(s / 3600) % 24;
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return [h, m, sec].map((n) => String(n).padStart(2, "0")).join(":");
  }

  /** sod → "HH:MM" (분 단위, 올림 — 도착 시각을 일찍 말하지 않도록) */
  function formatHM(sod) {
    const s = Math.ceil(mod(sod, DAY) / 60) * 60;
    const h = Math.floor(s / 3600) % 24;
    const m = Math.floor((s % 3600) / 60);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  /** 초 → "N분 M초" */
  function formatDuration(sec) {
    const s = Math.max(0, Math.round(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    if (m === 0) return `${r}초`;
    return r === 0 ? `${m}분` : `${m}분 ${r}초`;
  }

  /** config 의 거리 값 읽기. 빈 값(null, "", undefined)이나 숫자가 아니면 NaN */
  function readMeters(v) {
    if (v === null || v === undefined || v === "") return NaN;
    return Number(v);
  }

  function kmhToMps(kmh) { return kmh / 3.6; }
  function mpsToKmh(mps) { return mps * 3.6; }

  /** 두 GPS 좌표 사이 거리(m) — 하버사인 공식 */
  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  /** 여러 번 측정한 속도(m/s)의 평균 */
  function averageSpeed(list) {
    if (!list.length) return null;
    return list.reduce((a, b) => a + b, 0) / list.length;
  }

  /**
   * 평소 속도 / 빠른 걸음 속도(km/h) 검사.
   * 빈 값(null)은 "아직 미설정"으로 보고 범위 검사만 건너뜁니다.
   * @returns {string|null} 오류 문장, 문제없으면 null
   */
  function validateSpeeds(normalKmh, fastKmh, limits) {
    const lim = limits || { min: 2, max: 8 };
    const bad = (v) => v !== null && v !== undefined && !(v >= lim.min && v <= lim.max);
    if (bad(normalKmh)) return `평소 속도는 ${lim.min}~${lim.max} km/h 사이여야 해요.`;
    if (bad(fastKmh)) return `빠른 걸음 속도는 ${lim.min}~${lim.max} km/h 사이여야 해요.`;
    if (normalKmh != null && fastKmh != null && !(fastKmh > normalKmh)) {
      return "빠른 걸음 속도는 평소 속도보다 커야 해요.";
    }
    return null;
  }

  // ───────────────────────── 신호표 ─────────────────────────

  /**
   * 신호표에서 특정 횡단보도·방향·시간대의 신호 값을 찾습니다.
   * 그 시간대 값이 없으면 "가장 가까운 시간대"(자정을 넘는 거리도 고려) 값을 쓰고
   * estimated=true 로 표시합니다. 거리가 같으면 이른 시간대를 씁니다.
   * @returns {{params, hourUsed, estimated}} 또는 데이터가 전혀 없으면 null
   */
  function getSignalParams(table, crosswalkId, direction, hour) {
    const cw = ((table && table.crosswalks) || []).find((c) => String(c.id) === String(crosswalkId));
    if (!cw || !cw.directions || !cw.directions[direction]) return null;
    const byHour = cw.directions[direction];
    const key = String(hour).padStart(2, "0");
    if (byHour[key]) return { params: byHour[key], hourUsed: hour, estimated: false };

    let best = null;
    for (const k of Object.keys(byHour)) {
      if (!/^\d{2}$/.test(k)) continue; // v3 형식(actuated, schedules)은 시간대 키가 아님
      const h = parseInt(k, 10);
      const diff = Math.abs(h - hour);
      const dist = Math.min(diff, 24 - diff);
      if (!best || dist < best.dist || (dist === best.dist && h < best.h)) {
        best = { h, dist };
      }
    }
    if (!best) return null;
    return {
      params: byHour[String(best.h).padStart(2, "0")],
      hourUsed: best.h,
      estimated: true,
    };
  }

  /**
   * 한 가지 신호 값(cycle/green/phase)으로 시각 t 의 신호 상태를 계산합니다.
   * (sod - phase_sec) % cycle_sec == 0 인 순간 초록불이 켜져 green_sec 동안 유지.
   * @returns {{isGreen, remaining, nextGreenStart}}
   *   remaining: 초록불이면 남은 초(아니면 0), nextGreenStart: t 이후(초과) 다음 초록불 시작 sod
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

  // ───────────────────────── 실시간 + 신호표 합치기 ─────────────────────────

  /**
   * 실시간 관측값으로 신호표의 위상(phase)만 고친 신호 값을 만듭니다.
   * live = { sod, state: "green"|"red", remaining } (sod = 관측 시각, remaining = 그때 남은 초)
   *  - 빨간불 remaining 초 뒤 → 초록불 시작
   *  - 초록불 remaining 초 뒤 → 초록불 끝 (초록 시작 = 끝 - green_sec)
   * 주기·초록 길이는 신호표 값을 그대로 씁니다(실시간 초록이 더 길면 그 값을 씀).
   */
  function liveAdjustedParams(base, live) {
    const cycle = base.cycle_sec;
    let green = base.green_sec;
    let greenStart;
    if (live.state === "green") {
      green = Math.min(cycle - 1, Math.max(green, live.remaining));
      greenStart = live.sod + live.remaining - green;
    } else {
      greenStart = live.sod + live.remaining;
    }
    return { cycle_sec: cycle, green_sec: green, phase_sec: mod(greenStart, cycle) };
  }

  /** 실시간 값이 계산에 쓸 수 있는 모양인지 */
  function isUsableLive(live) {
    return !!live && (live.state === "green" || live.state === "red") &&
      Number.isFinite(live.remaining) && live.remaining >= 0 && Number.isFinite(live.sod);
  }

  // ───────────────────────── 요일 · 엄격한 "예상" 기준 ─────────────────────────

  const DOW = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const DEFAULT_PARAMS = { cycle_sec: 150, green_sec: 30, phase_sec: 0 }; // 아무 정보도 없을 때 평균 대기 어림용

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

  // ── 신호표 v3: crosswalks[].directions[DIR] = { actuated, schedules: { weekday|saturday|sunday: [구간…] } }
  //    구간 = { from_sec, to_sec, cycle_sec, phase_sec, green_sec } — from_sec ≤ 하루 중 초 < to_sec 일 때 씀

  /** 신호표 v3 의 방향 하나 (없거나 v3 형식이 아니면 null) */
  function scheduleDirection(table, crosswalkId, direction) {
    const cw = ((table && table.crosswalks) || []).find((c) => String(c.id) === String(crosswalkId));
    const d = cw && cw.directions && cw.directions[direction];
    return d && d.schedules ? d : null;
  }

  /** 신호표에 감응식(actuated: true)으로 표시된 방향인지 → 신호표 예측을 쓰지 않음 */
  function isActuatedDir(table, crosswalkId, direction) {
    const d = scheduleDirection(table, crosswalkId, direction);
    return !!(d && d.actuated);
  }

  /** 그 방향 모든 구간의 green_sec 중앙값 (green_sec 가 null 인 구간에 씀) */
  function medianGreen(d) {
    const g = [];
    for (const list of Object.values(d.schedules || {})) {
      for (const seg of list || []) if (Number.isFinite(seg.green_sec)) g.push(seg.green_sec);
    }
    return g.length ? median(g) : null;
  }

  /**
   * 시각 t(하루 중 초, 하루를 넘어도 됨)가 든 구간.
   * @returns {{params, fromSod, untilSod, from, to, greenFilled}} — fromSod/untilSod 는 t 와 같은 기준의 초.
   *   어느 구간에도 안 들면 null
   */
  function scheduleSegment(table, crosswalkId, direction, dayType, t) {
    const d = scheduleDirection(table, crosswalkId, direction);
    const list = d && d.schedules[dayType];
    if (!Array.isArray(list)) return null;
    const tm = mod(t, 86400);
    const base = t - tm;
    const seg = list.find((x) => x.from_sec <= tm && tm < x.to_sec);
    if (!seg || !Number.isFinite(seg.cycle_sec) || !Number.isFinite(seg.phase_sec)) return null;
    let green = seg.green_sec;
    const greenFilled = !Number.isFinite(green);
    if (greenFilled) green = medianGreen(d);
    if (!Number.isFinite(green)) return null;
    return {
      params: { cycle_sec: seg.cycle_sec, green_sec: green, phase_sec: seg.phase_sec },
      fromSod: base + seg.from_sec, untilSod: base + seg.to_sec,
      from: seg.from, to: seg.to, greenFilled,
    };
  }

  /** t 이후(초과) 같은 날 처음 시작하는 구간의 시작 시각 (없으면 null) */
  function nextSegmentStart(table, crosswalkId, direction, dayType, t) {
    const d = scheduleDirection(table, crosswalkId, direction);
    const list = (d && d.schedules[dayType]) || [];
    const tm = mod(t, 86400);
    let best = null;
    for (const x of list) if (x.from_sec > tm && (best === null || x.from_sec < best)) best = x.from_sec;
    return best === null ? null : t - tm + best;
  }

  /**
   * 주기·초록 길이 "힌트"(실시간 기준점 만들 때 놓친 주기 수 맞추기용).
   * 그 시각 구간 → 없으면 같은 요일 종류에서 시간이 가장 가까운 구간 → 다른 요일 종류.
   * 감응식 방향이어도 돌려줌(예측이 아니라 힌트라서). 하나도 없으면 null
   */
  function scheduleHint(table, crosswalkId, direction, dayType, t) {
    const seg = scheduleSegment(table, crosswalkId, direction, dayType, t);
    if (seg) return seg.params;
    const d = scheduleDirection(table, crosswalkId, direction);
    if (!d) return null;
    const tm = mod(t, 86400);
    const types = [dayType].concat(["weekday", "saturday", "sunday"].filter((x) => x !== dayType));
    for (const ty of types) {
      let best = null;
      for (const x of d.schedules[ty] || []) {
        const dist = Math.min(Math.abs(tm - x.from_sec), Math.abs(tm - (x.to_sec - 1)));
        if (!best || dist < best.dist) best = { x, dist };
      }
      if (best) {
        const g = Number.isFinite(best.x.green_sec) ? best.x.green_sec : medianGreen(d);
        return { cycle_sec: best.x.cycle_sec, green_sec: g, phase_sec: best.x.phase_sec };
      }
    }
    return null;
  }

  /** 신호 정보가 없을 때 아무 때나 도착하면 평균 몇 초 기다리는지: (빨간불 길이)² ÷ (2 × 주기) */
  function expectedWait(params) {
    const red = Math.max(0, params.cycle_sec - params.green_sec);
    return (red * red) / (2 * params.cycle_sec);
  }

  /**
   * 신호 정보가 없을 때 "최악" 대기: 막 빨간불이 켜졌을 때 도착 = 주기 − 초록 시간.
   * 주기·초록을 모르면 150 − 30 = 120초. (경로 비교에만 씀)
   */
  function worstWait(params) {
    const p = params && Number.isFinite(params.cycle_sec) && Number.isFinite(params.green_sec) ? params : DEFAULT_PARAMS;
    return Math.max(0, p.cycle_sec - p.green_sec);
  }

  /**
   * 횡단보도 하나의 "신호 모델". 시각 t 에 어떤 신호 값을 쓸지 정합니다.
   * 화면의 카운트다운(0이 되면 상태 바뀜)도 이 모델로 계산합니다.
   *
   * 우선순위 (opts.strict = true, 앱에서 씀)
   *  1. opts.chain  : 실시간 기준점으로 이어서 계산 (source "live" = 20초 이내 관측, "chain" = 이어서 계산)
   *  2. 감응식(opts.actuated, 신호표의 actuated: true, 기록에 감응식 표시) → 정보 없음
   *  3. opts.history(hour): 이 휴대폰이 그 요일·시간대에 관측한 기록 (source "history")
   *  4. 신호표 v3: 요일 종류(opts.dayType 또는 opts.dow) 의 구간 중 from_sec ≤ t < to_sec 인 것 (source "table")
   *  5. 그 밖(어느 구간에도 안 듦) → source "none": 남은 초를 보여 주지 않고, 경로 계산은 평균 대기 시간으로만 어림
   *
   * opts.strict 가 없으면(1번째 버전 방식) 가까운 시간대 신호표 값을 "추정"으로 씁니다.
   * live = { sod, state, remaining } 를 주면 관측 시각부터 horizonSec 동안 그 위상으로 맞춥니다.
   * @returns 모델 { paramsAt(t), stateAt(t) } — 쓸 정보가 하나도 없으면(엄격 모드 아님) null
   */
  function makeSignalModel(table, crosswalkId, direction, live, opts) {
    const o = opts || {};
    const horizon = o.horizonSec || LIVE_HORIZON_SEC;
    const strict = !!o.strict;
    let liveParams = null;
    let liveEstimated = false;
    if (isUsableLive(live)) {
      const base = getSignalParams(table, crosswalkId, direction, hourOf(live.sod));
      if (base) {
        liveParams = liveAdjustedParams(base.params, live);
        liveEstimated = base.estimated;
      }
    }
    const chain = o.chain && o.chain.params ? o.chain : null;
    const dayType = o.dayType || dayTypeOf(o.dow);
    const tableActuated = isActuatedDir(table, crosswalkId, direction);
    const anyInfo = getSignalParams(table, crosswalkId, direction, 0) ||
      (scheduleDirection(table, crosswalkId, direction)
        ? { params: scheduleHint(table, crosswalkId, direction, dayType, 0), estimated: true } : null);
    // 엄격 모드가 아니면, 신호표에 전혀 없을 때 모델을 만들 수 없음 (1번째 버전과 같음)
    if (!strict && !liveParams && !chain && !anyInfo) return null;
    const fallback = (anyInfo && anyInfo.params) || DEFAULT_PARAMS;

    function paramsAt(t) {
      if (chain && t >= chain.fromSod - 1 && t < chain.untilSod) {
        return { params: chain.params, estimated: false, source: chain.fresh ? "live" : "chain",
          baseAgeSec: chain.ageSec, until: chain.untilSod };
      }
      if (liveParams && t >= live.sod - 1 && t < live.sod + horizon) {
        return { params: liveParams, estimated: liveEstimated, source: "live",
          until: live.sod + horizon };
      }
      let until = (Math.floor(t / 3600) + 1) * 3600; // 다음 정시에 시간대가 바뀜
      if (chain && t < chain.fromSod - 1) until = Math.min(until, chain.fromSod - 1);
      if (liveParams && t < live.sod - 1) until = Math.min(until, live.sod - 1);

      if (strict) {
        const h = hourOf(t);
        const seg = scheduleSegment(table, crosswalkId, direction, dayType, t);
        // 구간이 바뀌는 시각(지금 구간 끝 또는 다음 구간 시작)에도 다시 계산
        const segEdge = seg ? seg.untilSod : nextSegmentStart(table, crosswalkId, direction, dayType, t);
        if (segEdge !== null && segEdge > t) until = Math.min(until, segEdge);
        const none = { params: (seg && seg.params) || fallback, estimated: true, source: "none", until };
        if (o.actuated || tableActuated) return none;
        const hp = o.history ? o.history(h) : null;
        if (hp && hp.actuated) return none;
        if (hp) return { params: hp, estimated: false, source: "history", hourUsed: h, until };
        if (seg) return { params: seg.params, estimated: false, source: "table", segment: `${seg.from}–${seg.to}`, until };
        return none;
      }
      const info = getSignalParams(table, crosswalkId, direction, hourOf(t));
      if (!info) return null;
      return { params: info.params, estimated: info.estimated, source: "table",
        hourUsed: info.hourUsed, until };
    }

    function stateAt(t) {
      const p = paramsAt(t);
      if (!p) return null;
      return Object.assign(signalStateAt(p.params, t), {
        estimated: p.estimated, source: p.source, baseAgeSec: p.baseAgeSec,
        reliable: p.source !== "none",
      });
    }

    return { paramsAt, stateAt, hasLive: !!liveParams || !!chain };
  }

  /**
   * 모델로 "언제 건너기 시작하는지" 계산합니다.
   * 규칙: 초록불이고 남은 초록불 ≥ need(건너는 시간 + 여유) 이면 바로 건넘.
   *       아니면 다음 초록불까지 기다림. (뛰어서 건너는 경우는 없음 → 놓친 것으로 처리)
   * 신호 값이 바뀌는 경계(정시, 실시간 유효 끝)를 넘으면 새 값으로 다시 계산합니다.
   * 신호 정보가 없는 구간(source "none")에 닿으면 평균 대기 시간으로 어림하고 unreliable 로 표시합니다.
   * opts.worst = true 면 평균 대신 최악 대기(주기 − 초록)로 어림합니다(경로 비교용).
   */
  function crossingWithModel(model, arriveSod, need, opts) {
    const worst = !!(opts && opts.worst);
    let t = arriveSod;
    let estimated = false;
    const hoursUsed = new Set();
    let arrivalState = null;

    for (let i = 0; i < 500; i++) {
      const p = model.paramsAt(t);
      if (!p) return { ok: false, error: "이 횡단보도·방향의 신호 데이터가 없습니다." };
      if (p.source === "none") {
        const w = worst ? worstWait(p.params) : expectedWait(p.params);
        return {
          ok: true, crossStart: t + w, wait: t + w - arriveSod, estimated: true,
          source: "none", unreliable: true, hoursUsed: [...hoursUsed],
          arrivalState: arrivalState || { isGreen: false, remaining: 0, nextGreenStart: t + w },
          missedShortGreen: false,
        };
      }
      if (p.estimated) estimated = true;
      if (p.hourUsed !== undefined) hoursUsed.add(p.hourUsed);

      const st = signalStateAt(p.params, t);
      if (!arrivalState) arrivalState = st;

      if (st.isGreen && st.remaining + 1e-9 >= need) {
        return {
          ok: true,
          crossStart: t,
          wait: t - arriveSod,
          estimated,
          source: p.source,          // 건너는 순간 쓴 정보: live / chain / history / table
          baseAgeSec: p.baseAgeSec,
          unreliable: false,
          hoursUsed: [...hoursUsed],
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

  /**
   * 횡단보도에 arriveSod 에 도착했을 때 언제 건너기 시작하는지 계산합니다. (1번째 버전과 같은 사용법)
   * opts.marginSec: 여유 시간(기본 0). opts.live: 실시간 관측값(없으면 신호표만).
   */
  function findCrossing(table, crosswalkId, direction, arriveSod, crossSec, opts) {
    const o = opts || {};
    const model = makeSignalModel(table, crosswalkId, direction, o.live || null);
    if (!model) return { ok: false, error: "이 횡단보도·방향의 신호 데이터가 없습니다." };
    return crossingWithModel(model, arriveSod, crossSec + (o.marginSec || 0));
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

  function median(a) {
    const s = a.slice().sort((x, y) => x - y);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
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

  /**
   * 관측한 초록 시작 시각들로 실제 주기 계산.
   * 간격이 주기의 몇 배인지(놓친 주기)는 hintSec(신호표 주기)로 나눠 맞춥니다.
   * 주기마다 4초 넘게 들쭉날쭉하면 irregular(감응식으로 봄).
   */
  function estimateCycle(starts, hintSec) {
    const iv = [];
    for (let i = 1; i < starts.length; i++) {
      const d = (starts[i] - starts[i - 1]) / 1000;
      if (d >= 20) iv.push(d);
    }
    if (!iv.length) return { cycle: hintSec || null, measured: false, irregular: false };
    const base = hintSec || Math.min(...iv);
    const per = iv.map((d) => d / Math.max(1, Math.round(d / base)));
    const cycle = median(per);
    const irregular = per.length >= 2 && per.some((x) => Math.abs(x - cycle) > 4);
    return { cycle, measured: true, irregular };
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

  /** 기준점으로 시각 tMs 의 신호 상태 (ms 단위) */
  function predictAnchor(anchor, tMs) {
    const c = anchor.cycle * 1000;
    const since = mod(tMs - anchor.ref, c);
    const isGreen = since < anchor.green * 1000;
    return {
      isGreen,
      remaining: isGreen ? (anchor.green * 1000 - since) / 1000 : 0,
      nextGreenStart: tMs - since + c,
    };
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
   * base: 신호표·기록의 주기/초록 길이 힌트 { cycle_sec, green_sec } (없어도 됨)
   * opts.biasSec: 초록 시작/끝 시각 보정(초, 기본 0)
   * @returns 새 track { starts, ends, anchor, streak, actuated, lastResult: "created"|"kept"|"reset", lastDiffSec, ... }
   */
  function updateTrack(track, obs, base, opts) {
    const tr = track ? { ...track } : { starts: [], ends: [], anchor: null, streak: 0, resets: [] };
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
      tr.resets = (tr.resets || []).filter((x) => x >= now - 15 * 60000).concat([now]);
    }
    if (ev.kind === "start") tr.starts = addEventTime(tr.starts, ev.at, now);
    else tr.ends = addEventTime(tr.ends, ev.at, now);

    const est = estimateCycle(tr.starts, base && base.cycle_sec);
    const cycle = est.cycle;
    const g = cycle ? estimateGreen(tr.starts, tr.ends, cycle, base && base.green_sec)
      : { green: null, measured: false };
    tr.cycleMeasured = est.measured;
    tr.greenMeasured = g.measured;
    // 감응식: 주기가 들쭉날쭉하거나, 15분 안에 기준점이 3번 넘게 어긋남
    tr.actuated = est.irregular || (tr.resets || []).length >= 3;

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

  /**
   * 이어서 계산을 끊는 시각: sod 가 든 신호표 구간의 끝(to_sec).
   * 구간 밖(신호표에 없는 시간)이면 다음 구간이 시작하는 시각. 둘 다 없으면 null
   */
  function segmentEndAfter(table, crosswalkId, direction, dayType, sod) {
    const seg = scheduleSegment(table, crosswalkId, direction, dayType, sod);
    if (seg) return seg.untilSod;
    return nextSegmentStart(table, crosswalkId, direction, dayType, sod);
  }

  /**
   * 감응식: 마지막 관측 하나만 "실시간"으로 씀 (freshSec 이 지나면 null → 정보 없음, 이어서 계산 안 함)
   *  초록 관측 → 초록 끝까지, 빨강 관측 → 초록 시작 직후(1초)까지 유효
   */
  function liveOnlyChain(track, nowMs, nowSod, c) {
    const ev = track && track.lastEvent;
    if (!ev || !track.lastObsAt) return null;
    const ageSec = Math.max(0, (nowMs - track.lastObsAt) / 1000);
    if (ageSec > (c.freshSec || 20)) return null;
    const toSod = (ms) => nowSod + (ms - nowMs) / 1000;
    const obsSod = toSod(track.lastObsAt);
    const evSod = toSod(ev.at);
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
   * 감응식(track.actuated 또는 ctx.liveOnly)이면 이어서 계산하지 않고 20초 이내 마지막 관측만 씀.
   * ctx = { table, id, dir, dayType, freshSec, maxSec, liveOnly, hint }
   * fresh: 마지막 관측이 freshSec(20초) 이내 → "실시간", 아니면 "이어서 계산(○분 전 기준)"
   */
  function chainFromTrack(track, nowMs, nowSod, ctx) {
    const c = ctx || {};
    if (track && (track.actuated || c.liveOnly)) return liveOnlyChain(track, nowMs, nowSod, c);
    if (!track || !track.anchor) return null;
    const a = track.anchor;
    const toSod = (ms) => nowSod + (ms - nowMs) / 1000;
    const confirmedSod = toSod(a.lastConfirmedAt);
    let until = confirmedSod + (c.maxSec || ANCHOR_MAX_SEC);
    if (c.table) {
      const cut = segmentEndAfter(c.table, c.id, c.dir, c.dayType || "weekday", confirmedSod);
      if (cut !== null) until = Math.min(until, cut);
    }
    if (until <= nowSod) return null;
    const ageSec = Math.max(0, (nowMs - a.lastConfirmedAt) / 1000);
    return {
      params: { cycle_sec: a.cycle, green_sec: a.green, phase_sec: mod(toSod(a.ref), a.cycle) },
      fromSod: toSod(a.createdAt) - a.cycle,
      untilSod: until,
      ageSec,
      fresh: ageSec <= (c.freshSec || 20),
    };
  }

  /** 교차로 하나의 다음 확인 간격: 확인할 방향이 모두 3번 연속 맞았으면 60초, 아니면 10초 */
  function pollIntervalFor(streaks, opts) {
    const o = opts || {};
    const need = o.streakNeeded || 3;
    const ok = streaks.length > 0 && streaks.every((s) => s >= need);
    return ok ? (o.slowMs || 60000) : (o.fastMs || 10000);
  }

  // ───────────────────────── 관측 기록 (요일·시간대별) ─────────────────────────

  function historyKey(id, dir, dow, hour) {
    return `${id}:${dir}:${dow}:${String(hour).padStart(2, "0")}`;
  }

  /** track → 저장할 기록 (주기를 실제로 잰 경우 또는 감응식으로 판단한 경우만) */
  function historyEntryFromTrack(track, nowMs, nowSod) {
    if (!track) return null;
    if (track.actuated) return { actuated: true };
    const a = track.anchor;
    if (!a || !track.cycleMeasured) return null;
    const refSod = nowSod + (a.ref - nowMs) / 1000;
    return {
      cycle_sec: Math.round(a.cycle * 10) / 10,
      green_sec: Math.round(a.green * 10) / 10,
      phase_sec: Math.round(mod(refSod, a.cycle) * 10) / 10,
      green_measured: !!track.greenMeasured,
      actuated: false,
    };
  }

  /** 기록 추가 (같은 칸이면 덮어쓰고 samples +1) → 새 기록 객체 */
  function recordHistory(hist, key, entry, nowMs) {
    const prev = hist && hist[key];
    return { ...(hist || {}), [key]: { ...entry, samples: (prev ? prev.samples || 0 : 0) + 1, updatedAt: nowMs } };
  }

  /** 기록에서 신호 값 꺼내기 (감응식 표시면 { actuated: true }, 없으면 null) */
  function historyParams(hist, id, dir, dow, hour) {
    const e = hist && hist[historyKey(id, dir, dow, hour)];
    if (!e) return null;
    if (e.actuated) return { actuated: true };
    return { cycle_sec: e.cycle_sec, green_sec: e.green_sec, phase_sec: e.phase_sec };
  }

  /** "기록 내보내기(JSON)" 내용 */
  function buildHistoryExport(hist, nowMs) {
    return {
      app: "GreenWalk",
      exportedAt: new Date(nowMs).toISOString(),
      note: "키 = 교차로:방향:요일:시간대(KST). phase_sec 은 signal_table.json 과 같은 뜻(하루 중 초 기준 초록 시작 위상).",
      records: hist || {},
    };
  }

  // ───────────────────────── 경로 ─────────────────────────

  /** 실시간 값 표의 키 ("1179:ET") */
  function liveKey(id, dir) { return `${id}:${dir}`; }

  /**
   * config 의 경로를 계산용 모양으로 펼칩니다.
   * { type: "crosswalk", ref: "sideWest" } → crosswalks.sideWest 의 값(id, 방향, 길이, 좌표)을 채움
   */
  function resolveRoutes(cfg) {
    return cfg.routes.map((route) => ({
      ...route,
      segments: route.segments.map((seg) => {
        if (seg.type !== "crosswalk" || !seg.ref) return { ...seg };
        const cw = cfg.crosswalks[seg.ref];
        if (!cw) throw new Error(`config.js: 경로 ${route.id} 의 횡단보도 "${seg.ref}" 가 crosswalks 에 없습니다.`);
        return { type: "crosswalk", key: seg.ref, ...cw };
      }),
    }));
  }

  /**
   * 경로 하나를 계산합니다. 횡단보도가 여러 개면 앞 횡단보도의 대기 시간까지 반영해
   * 다음 횡단보도 도착 시각을 계산합니다.
   * opts: { marginSec (기본 0), live: { "id:DIR": 실시간 관측값 },
   *         modelFor(id, dir): 앱이 만든 신호 모델(실시간·이어서 계산·기록·신호표) — 있으면 이것을 씀,
   *         worst: 신호 정보 없는 횡단보도를 최악 대기로 계산 (보통은 직접 주지 않음) }
   * 신호 정보 없는 횡단보도가 있으면(unreliable) 최악 대기로 한 번 더 계산해 worstArriveSod 에 넣습니다.
   * 경로 비교(정렬)는 compareSod(= 정보 없음이 있으면 worstArriveSod, 아니면 arriveSod)로 합니다.
   * 화면의 도착 시각(arriveSod)은 평균 대기 기준 그대로입니다.
   * @returns {{route, ok, steps, arriveSod, worstArriveSod, compareSod, totalSec, totalWait, estimated, usedLive, unreliable, error}}
   */
  function computeRoute(route, table, speedMps, departSod, opts) {
    const o = opts || {};
    const margin = o.marginSec || 0;
    let t = departSod;
    let totalWait = 0;
    let estimated = false;
    let usedLive = false;
    let unreliable = false;
    const steps = [];

    for (const seg of route.segments) {
      if (seg.type === "walk") {
        const d = readMeters(seg.distance_m);
        if (!(d >= 0)) {
          return { route, ok: false, error: `"${seg.label}" 거리가 비어 있습니다(config.js).` };
        }
        const dur = d / speedMps;
        steps.push({ type: "walk", label: seg.label, distance: d, start: t, duration: dur,
          fromGps: !!seg.fromGps });
        t += dur;
      } else if (seg.type === "crosswalk") {
        const len = readMeters(seg.length_m);
        if (!(len > 0)) {
          return { route, ok: false, error: `"${seg.label}" 횡단보도 길이가 비어 있습니다(config.js).` };
        }
        const crossSec = len / speedMps;
        const model = o.modelFor ? o.modelFor(seg.crosswalk_id, seg.direction) : null;
        const live = o.live ? o.live[liveKey(seg.crosswalk_id, seg.direction)] : null;
        const r = model ? crossingWithModel(model, t, crossSec + margin, { worst: o.worst })
          : findCrossing(table, seg.crosswalk_id, seg.direction, t, crossSec, { marginSec: margin, live });
        if (!r.ok) return { route, ok: false, error: `${seg.label}: ${r.error}` };
        steps.push({
          type: "crosswalk",
          key: seg.key,
          label: seg.label,
          short: seg.short || seg.label,
          crosswalkId: seg.crosswalk_id,
          direction: seg.direction,
          length: len,
          arrive: t,
          crossStart: r.crossStart,
          wait: r.wait,
          crossSec,
          estimated: r.estimated,
          source: r.source,
          baseAgeSec: r.baseAgeSec,
          unreliable: !!r.unreliable,
          hoursUsed: r.hoursUsed,
          arrivalState: r.arrivalState,
          missedShortGreen: r.missedShortGreen,
        });
        totalWait += r.wait;
        if (r.estimated) estimated = true;
        if (r.source === "live") usedLive = true;
        if (r.unreliable) unreliable = true;
        t = r.crossStart + crossSec;
      }
    }
    let worstArriveSod = t;
    if (unreliable && !o.worst) {
      const w = computeRoute(route, table, speedMps, departSod, Object.assign({}, o, { worst: true }));
      if (w.ok) worstArriveSod = w.arriveSod;
    }
    return {
      route, ok: true, steps,
      departSod, arriveSod: t, worstArriveSod, compareSod: worstArriveSod,
      totalSec: t - departSod, totalWait, estimated, usedLive, unreliable,
    };
  }

  /** 경로 비교에 쓰는 도착 시각: 신호 정보 없는 횡단보도가 있으면 최악 대기 기준 */
  function compareSodOf(r) {
    return Number.isFinite(r.compareSod) ? r.compareSod : r.arriveSod;
  }

  /** 결과 정렬: (최악 대기 기준) 도착이 빠른 순, 계산 실패한 경로는 맨 뒤 */
  function sortResults(results) {
    return results.slice().sort((a, b) => {
      if (a.ok !== b.ok) return a.ok ? -1 : 1;
      if (!a.ok) return 0;
      return compareSodOf(a) - compareSodOf(b);
    });
  }

  /** 모든 경로를 계산해서 도착이 빠른 순으로 정렬 */
  function computeAllRoutes(routes, table, speedMps, departSod, opts) {
    return sortResults(routes.map((r) => computeRoute(r, table, speedMps, departSod, opts)));
  }

  /**
   * 걸어가는 중의 "남은 경로"를 만듭니다.
   *  - passedKeys: 이미 건넌 횡단보도 키 목록
   *  - pos: 현재 위치 {lat, lon} (없으면 config 거리 그대로)
   *  - dest: 도착지 좌표 {lat, lon}
   *  - factor: 직선거리 보정 (기본 1.2)
   * 이미 건넌 횡단보도가 이 경로의 "앞부분"이 아니면 이 경로는 더 이상 쓸 수 없음(invalid).
   * 다음 걷는 구간의 거리는 현재 위치에서 다음 횡단보도(없으면 도착지)까지 직선거리 × factor.
   * @returns {{invalid, route, next, distanceToNext}}
   */
  function remainingRoute(route, passedKeys, pos, dest, factor) {
    const f = factor || 1.2;
    const passed = new Set(passedKeys || []);
    const cwIdx = [];
    route.segments.forEach((s, i) => { if (s.type === "crosswalk") cwIdx.push(i); });
    let k = 0;
    while (k < cwIdx.length && passed.has(route.segments[cwIdx[k]].key)) k++;
    // 건넌 횡단보도가 모두 이 경로의 앞쪽 k 개 안에 있어야 함
    const prefix = new Set(cwIdx.slice(0, k).map((i) => route.segments[i].key));
    for (const key of passed) {
      if (!prefix.has(key)) return { invalid: true, route: null, next: null, distanceToNext: null };
    }
    const startIdx = k === 0 ? 0 : cwIdx[k - 1] + 1;
    const segs = route.segments.slice(startIdx).map((s) => ({ ...s }));
    const next = k < cwIdx.length ? route.segments[cwIdx[k]] : null;
    const target = next || dest;

    let distanceToNext = null;
    if (pos && target && Number.isFinite(target.lat) && Number.isFinite(target.lon)) {
      distanceToNext = haversineMeters(pos.lat, pos.lon, target.lat, target.lon) * f;
      const firstWalk = segs.find((s) => s.type === "walk");
      const firstCw = segs.findIndex((s) => s.type === "crosswalk");
      const walkIdx = segs.indexOf(firstWalk);
      if (firstWalk && (firstCw === -1 || walkIdx < firstCw)) {
        firstWalk.distance_m = distanceToNext;
        firstWalk.label = `현재 위치 → ${next ? (next.short || next.label) : "도착지"}`;
        firstWalk.fromGps = true;
      } else {
        segs.unshift({ type: "walk", label: "현재 위치 →", distance_m: distanceToNext, fromGps: true });
      }
    }
    return { invalid: false, route: { ...route, segments: segs }, next, distanceToNext };
  }

  /** 결과에서 건너는 순서를 문장으로: "A → B 순서로 건너세요." */
  function orderSentence(result) {
    if (!result || !result.ok) return "";
    const names = result.steps.filter((s) => s.type === "crosswalk").map((s) => s.short);
    if (names.length === 0) return "남은 횡단보도가 없어요. 도착지로 가세요.";
    if (names.length === 1) return `남은 횡단보도: ${names[0]}`;
    return `${names.join(" → ")} 순서로 건너세요.`;
  }

  /**
   * 같은 사거리에서 건너는 순서가 다른 경로 두 개(B-1, B-2)를 비교합니다.
   * @returns {{faster, slower, diffSec, same}} 비교할 수 없으면 null
   */
  function compareOrders(results, ids) {
    const [a, b] = ids.map((id) => results.find((r) => r.route && r.route.id === id));
    if (!a || !b || !a.ok || !b.ok) return null;
    const diff = compareSodOf(a) - compareSodOf(b);
    const faster = diff <= 0 ? a : b;
    const slower = faster === a ? b : a;
    return { faster, slower, diffSec: Math.abs(diff), same: Math.abs(diff) < 3 };
  }

  /** 사거리 순서 비교를 문장으로 */
  function orderCompareSentence(cmp, placeName) {
    if (!cmp) return "";
    const names = (r) => r.steps.filter((s) => s.type === "crosswalk").map((s) => s.short);
    if (cmp.same) {
      return `${placeName}: 어느 순서로 건너도 도착 시각이 비슷해요.`;
    }
    const [s1] = names(cmp.slower);
    return `${placeName}에서는 ${names(cmp.faster).join(" → ")} 순서로 건너세요. ` +
      `${s1}부터 건너는 것보다 약 ${formatDuration(cmp.diffSec)} 빨라요.`;
  }

  /**
   * 실시간 신호를 불러올 교차로 id 목록 (T-Data 호출 횟수를 줄이기 위해 필요한 것만).
   *  - 걷는 중(walking=true): 추천 경로의 "다음 횡단보도" 교차로 하나만
   *  - 결과 보기: 아직 쓸 수 있는 경로들의 남은 횡단보도 교차로 전부(중복 제거)
   *  - 남은 횡단보도가 없으면 빈 목록 → 호출하지 않음
   * results: computeRoute 결과 목록(남은 경로 기준), best: 추천 결과
   */
  function signalIdsToPoll(results, best, walking, maxIds) {
    const max = maxIds || 5; // /api/signal 은 한 번에 최대 5곳
    if (walking) {
      const next = best && best.ok ? best.steps.find((s) => s.type === "crosswalk") : null;
      return next ? [Number(next.crosswalkId)] : [];
    }
    const ids = new Set();
    for (const r of results || []) {
      if (!r.ok) continue;
      for (const s of r.steps) if (s.type === "crosswalk") ids.add(Number(s.crosswalkId));
    }
    return [...ids].sort((a, b) => a - b).slice(0, max);
  }

  // ───────────────────────── 하루 호출 한도 (T-Data 개발 계정 1,000회/일) ─────────────────────────

  /** 시각(ms) → KST 날짜 "YYYY-MM-DD" (한도는 날짜별로 셈) */
  function kstDateString(ms) {
    return new Date(ms + KST_OFFSET_SEC * 1000).toISOString().slice(0, 10);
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

  // ───────────────────────── 제자리에 있는지 (호출 쉬기) ─────────────────────────

  /**
   * 위치 기록 정리: windowMs(5분)보다 오래된 것은 버리되, 기간을 덮는지 알 수 있게 가장 최근의 오래된 1개는 남김.
   * samples: [{ t, lat, lon }] (시간순)
   */
  function pruneSamples(samples, nowMs, windowMs) {
    const w = windowMs || 300000;
    const cut = nowMs - w;
    let firstIn = samples.findIndex((s) => s.t >= cut);
    if (firstIn === -1) firstIn = samples.length;
    return samples.slice(Math.max(0, firstIn - 1));
  }

  /**
   * windowMs(5분) 동안 radiusM(30m) 안에서만 있었으면 true.
   * 기록이 5분을 덮지 못하면(아직 5분 안 지남) false. 최근 위치에서 30m 넘게 벗어난 점이 있으면 false
   * → 다시 움직이는 순간 바로 false 가 되어 호출이 다시 시작됩니다.
   * 휴대폰은 움직이지 않으면 새 위치를 안 줄 수도 있으므로, 5분 넘게 새 위치가 없어도 "제자리"로 봅니다.
   */
  function isStationary(samples, nowMs, opts) {
    const w = (opts && opts.windowMs) || 300000;
    const r = (opts && opts.radiusM) || 30;
    const kept = pruneSamples(samples || [], nowMs, w);
    if (kept.length < 1 || kept[0].t > nowMs - w) return false;
    const last = kept[kept.length - 1];
    return kept.every((s) => haversineMeters(s.lat, s.lon, last.lat, last.lon) <= r);
  }

  // ───────────────────────── 걷는 중 "빨리 / 천천히" 안내 ─────────────────────────

  function roundUp1(x) { return Math.ceil(x * 10 - 1e-9) / 10; }
  function round1(x) { return Math.round(x * 10) / 10; }

  /**
   * 다음 횡단보도까지 distance_m 남았을 때 지금 어떻게 걸을지 안내합니다.
   * "건널 수 있음" = 도착 시점에 초록불 && 남은 초록 ≥ 횡단보도 길이 ÷ 평소 속도 + 여유
   *  1. 평소 속도로 건널 수 있음 → keep   "그대로 가세요"
   *  2. 빠른 걸음이면 더 이른 초록불에 건널 수 있음 → faster "조금 빨리 걸으세요 (약 ○km/h)"
   *     (○ = 그 초록불을 잡는 데 필요한 최소 속도, 평소~빠른 걸음 사이)
   *  3. 둘 다 불가 → 다음 초록불 시작에 맞춰 도착하는 속도
   *       2km/h 이상이면 slower "천천히 가세요", 더 느려야 하면 wait "평소대로 가세요, 약 ○초 기다려요"
   * 뛰는 속도는 없으며 어떤 경우에도 "뛰"라는 말을 만들지 않습니다.
   * p: { model, nowSod, distance_m, length_m, normalMps, fastMps, marginSec, minSlowKmh }
   */
  function speedGuidance(p) {
    const D = Math.max(0, p.distance_m);
    const vN = p.normalMps;
    const vF = p.fastMps && p.fastMps > vN ? p.fastMps : null;
    const need = p.length_m / vN + (p.marginSec == null ? 5 : p.marginSec);
    const minSlow = p.minSlowKmh || 2;
    const now = p.nowSod;

    // 신호 정보가 없으면(기록 없는 시간대·감응식) 빨리/천천히 안내를 하지 않음
    const NOINFO = { kind: "noinfo", tone: "gray", text: "신호 정보 없음 – 신호 보고 건너세요" };
    const tN = now + D / vN;
    const stNow = p.model.stateAt(now);
    const stArr = p.model.stateAt(tN);
    if (!stNow || !stArr || stNow.source === "none" || stArr.source === "none") return NOINFO;

    // 1. 평소 속도: 도착하자마자 건널 수 있으면
    const cN = crossingWithModel(p.model, tN, need);
    if (cN.ok && cN.unreliable) return NOINFO;
    if (!cN.ok) {
      return { kind: "unknown", tone: "gray", text: "평소대로 가세요 (신호 정보 부족)" };
    }
    if (cN.wait < 0.5) {
      return { kind: "keep", tone: "green", text: "그대로 가세요", arriveSod: tN };
    }

    // 2. 빠른 걸음(뛰기 아님)이면 평소보다 "이른 초록불"에 건널 수 있을 때
    //    (도착 때 초록이거나, 잠깐 기다려 곧 켜지는 초록불을 잡는 경우 모두)
    if (vF) {
      const tF = now + D / vF;
      const cF = crossingWithModel(p.model, tF, need);
      if (cF.ok && !cF.unreliable && cF.crossStart < cN.crossStart - 0.5) {
        // 그 초록불을 놓치지 않는 가장 늦은 도착 시각 → 필요한 최소 속도
        const st = p.model.stateAt(cF.crossStart);
        const latest = cF.crossStart + (st ? st.remaining : 0) - need;
        const req = latest > now ? D / (latest - now) : vF;
        const kmh = roundUp1(mpsToKmh(Math.min(vF, Math.max(vN, req))));
        return { kind: "faster", tone: "green", text: `조금 빨리 걸으세요 (약 ${kmh}km/h)`,
          speedKmh: kmh, arriveSod: tF };
      }
    }

    // 3. 다음 초록불 시작에 맞추기
    const G = cN.crossStart;
    const waitSec = G - tN;
    const slowMps = G > now ? D / (G - now) : 0;
    const slowKmh = mpsToKmh(slowMps);
    if (slowKmh >= minSlow) {
      const kmh = round1(slowKmh);
      return { kind: "slower", tone: "red", text: `천천히 가세요 (약 ${kmh}km/h)`,
        speedKmh: kmh, greenAtSod: G, waitSec: 0 };
    }
    const w = Math.max(1, Math.round(waitSec));
    return { kind: "wait", tone: "red", text: `평소대로 가세요, 약 ${w}초 기다려요`,
      waitSec: w, greenAtSod: G };
  }

  /**
   * 안내가 오락가락하지 않게 붙잡아 둡니다.
   *  - 한 번 바꾼 안내(kind)는 최소 holdMs(8초) 유지
   *  - 새 판단이 confirmCount 번 연속(약 3초) 같을 때만 "확실히 바뀐 것"으로 봄
   *  - 같은 kind 안에서 숫자(속도, 초)는 바로 갱신
   * prev: 이전 상태(처음엔 null), next: speedGuidance 결과, nowMs: 현재 시각(ms)
   * @returns 새 상태 { shown, since, pending, pendingCount }
   */
  function stabilizeGuidance(prev, next, nowMs, opts) {
    const holdMs = (opts && opts.holdMs) || 8000;
    const confirm = (opts && opts.confirmCount) || 3;
    if (!prev || !prev.shown) {
      return { shown: next, since: nowMs, pending: null, pendingCount: 0 };
    }
    if (next.kind === prev.shown.kind) {
      return { shown: next, since: prev.since, pending: null, pendingCount: 0 };
    }
    const sameCandidate = prev.pending && prev.pending.kind === next.kind;
    const count = sameCandidate ? prev.pendingCount + 1 : 1;
    if (count >= confirm && nowMs - prev.since >= holdMs) {
      return { shown: next, since: nowMs, pending: null, pendingCount: 0 };
    }
    return { shown: prev.shown, since: prev.since, pending: next, pendingCount: count };
  }

  // ───────────────────────── 횡단보도를 건넜는지 (GPS) ─────────────────────────

  /** 기준점(lat0, lon0)에서 (lat, lon)까지 동(x)·북(y) 방향 거리(m) */
  function localXY(lat, lon, lat0, lon0) {
    const y = (lat - lat0) * 111320;
    const x = (lon - lon0) * 111320 * Math.cos((lat0 * Math.PI) / 180);
    return { x, y };
  }

  /**
   * GPS 위치로 "이 횡단보도를 건넜는지" 판단합니다.
   * cw.axis: 건너는 방향. "ew" = 동-서로 건넘(강서로 횡단), "ns" = 남-북으로 건넘(옆길 횡단)
   * 횡단보도 근처 띠(옆으로 ±25m) 안에서, 한쪽 끝(길이의 1/4 이상 떨어진 곳)에서
   * 반대쪽 끝으로 넘어가면 건넌 것으로 봅니다.
   * track: 이전 상태({side}), 처음엔 {}. @returns { side, crossed }
   */
  function updateCrossingTrack(track, cw, pos, bandM) {
    const band = bandM || 25;
    const { x, y } = localXY(pos.lat, pos.lon, cw.lat, cw.lon);
    const along = cw.axis === "ns" ? y : x;
    const perp = cw.axis === "ns" ? x : y;
    const edge = Math.max(4, Math.min(10, (Number(cw.length_m) || 20) / 4));
    let side = 0;
    if (Math.abs(perp) <= band) side = along >= edge ? 1 : along <= -edge ? -1 : 0;
    const prevSide = track && track.side ? track.side : 0;
    if (Math.abs(perp) > band * 2) return { side: 0, crossed: false }; // 멀리 벗어나면 초기화
    if (side !== 0 && prevSide !== 0 && side !== prevSide) return { side, crossed: true };
    return { side: side !== 0 ? side : prevSide, crossed: false };
  }

  // ───────────────────────── 경로 선택 · 카드 · 지도 선 ─────────────────────────

  /** 걸리는 시간(분) — 카드·말풍선 큰 글씨용 (최소 1분) */
  function routeMinutes(result) {
    return Math.max(1, Math.round((result.totalSec || 0) / 60));
  }

  /**
   * 경로 카드·말풍선에 쓸 값 (글로 쓴 경로 설명은 넣지 않음: 시간·도착·횡단보도 수·신호 대기만)
   * @returns {{id, title, bubble, minutes, minutesText, arriveText, crosswalks, waitText, noinfo}}
   */
  function routeSummary(result, isBest) {
    const min = routeMinutes(result);
    const title = isBest ? "추천" : result.route.name;
    const cws = (result.steps || []).filter((s) => s.type === "crosswalk").length;
    return {
      id: result.route.id,
      title,
      bubble: `${title} ${min}분`,
      minutes: min,
      minutesText: `${min}분`,
      arriveText: `${result.unreliable ? "약 " : ""}${formatHM(result.arriveSod)} 도착`,
      crosswalks: cws,
      waitText: `신호 대기 ${formatDuration(result.totalWait || 0)}`,
      // 카드 한 줄: "17:38 도착 · 횡단보도 2 · 대기 1분 13초"
      metaText: `${result.unreliable ? "약 " : ""}${formatHM(result.arriveSod)} 도착 · 횡단보도 ${cws} · 대기 ${formatDuration(result.totalWait || 0)}`,
      noinfo: !!result.unreliable,
      homeBased: !!result.homeBased,   // GPS 대신 config 거리(집 출발 기준)로 계산
    };
  }

  /** 카드 순서: 추천 경로가 맨 앞, 나머지는 (비교 기준) 빠른 순. 쓸 수 없는(invalid) 경로는 뺌 */
  function cardOrder(results, bestId) {
    const list = sortResults(results.filter((r) => !r.invalid));
    const i = list.findIndex((r) => r.ok && r.route.id === bestId);
    if (i > 0) list.unshift(list.splice(i, 1)[0]);
    return list;
  }

  /**
   * 지금 선택된 경로 id: 사람이 고른 경로(manualId)가 계산 가능하면 그것, 아니면 추천 경로.
   */
  function chooseSelected(results, bestId, manualId) {
    if (manualId && results.some((r) => r.ok && r.route.id === manualId)) return manualId;
    return bestId || null;
  }

  /**
   * 지도에 그릴 선: GPS 위치가 경로 선에서 onPathM(기본 30m) 안이면 가장 가까운 점부터 실선,
   * 멀면 경로 전체를 실선으로 그리고 "현재 위치 → 첫 지점"을 점선으로.
   * path: [[lat, lon], ...], pos: {lat, lon} 또는 null
   * @returns {{ solid: [[lat, lon]...], dashed: [[lat, lon],[lat, lon]] | null }}
   */
  function pathFromPosition(path, pos, onPathM) {
    const pts = (path || []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (!pos || pts.length < 2) return { solid: pts, dashed: null };
    const lim = onPathM || 30;
    let best = null;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = localXY(pts[i][0], pts[i][1], pos.lat, pos.lon);
      const b = localXY(pts[i + 1][0], pts[i + 1][1], pos.lat, pos.lon);
      const dx = b.x - a.x, dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      const u = len2 > 0 ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / len2)) : 0;
      const d = Math.hypot(a.x + u * dx, a.y + u * dy);
      if (!best || d < best.d) best = { i, u, d };
    }
    if (best.d > lim) return { solid: pts, dashed: [[pos.lat, pos.lon], pts[0]] };
    const p0 = pts[best.i], p1 = pts[best.i + 1];
    const proj = [p0[0] + (p1[0] - p0[0]) * best.u, p0[1] + (p1[1] - p0[1]) * best.u];
    return { solid: [proj].concat(pts.slice(best.i + 1)), dashed: null };
  }

  /**
   * GPS 위치를 이 경로 계산에 쓸지: 경로 첫 지점(강서로 도착 지점)에서 maxM(기본 1.5km) 이내일 때만.
   * 더 멀면(예: 집에서 앱을 켬) GPS 거리 대신 config 거리로 계산("집 출발 기준"), 점선도 안 그림.
   */
  function gpsNearRoute(path, pos, maxM) {
    if (!pos || !Array.isArray(path) || !path.length) return false;
    return haversineMeters(pos.lat, pos.lon, path[0][0], path[0][1]) <= (maxM || 1500);
  }

  /**
   * 지도 말풍선이 서로(그리고 신호 표시와) 겹치지 않게 놓을 자리를 고릅니다. (화면 픽셀 단위)
   * items: [{ id, x, y, w, h, side }] — (x, y) = 기준점, side = 먼저 해 볼 방향. 앞에 있는 것부터 자리를 잡음
   * obstacles: [{ left, top, w, h }] — 피해야 할 것(신호 표시 등)
   * @returns { id: { left, top, side } } — 말풍선 왼쪽 위 (기준점 기준이 아니라 화면 좌표)
   */
  const BUBBLE_SIDES = ["e", "w", "ne", "nw", "se", "sw", "n", "s"];
  function bubbleRect(x, y, w, h, side, extra) {
    const g = 8 + (extra || 0);
    switch (side) {
      case "w": return { left: x - g - w, top: y - h / 2 };
      case "ne": return { left: x + g, top: y - g - h };
      case "nw": return { left: x - g - w, top: y - g - h };
      case "se": return { left: x + g, top: y + g };
      case "sw": return { left: x - g - w, top: y + g };
      case "n": return { left: x - w / 2, top: y - g - h };
      case "s": return { left: x - w / 2, top: y + g };
      default: return { left: x + g, top: y - h / 2 }; // "e"
    }
  }
  function rectsOverlap(a, b, pad) {
    const p = pad || 0;
    return a.left < b.left + b.w + p && b.left < a.left + a.w + p && a.top < b.top + b.h + p && b.top < a.top + a.h + p;
  }
  function placeBubbles(items, obstacles, opts) {
    const o = opts || {};
    const pad = o.pad == null ? 3 : o.pad;
    const placed = (obstacles || []).map((r) => ({ ...r }));
    const out = {};
    for (const it of items) {
      const sides = [it.side || "e"].concat(BUBBLE_SIDES.filter((x) => x !== it.side));
      let pick = null;
      for (const extra of [0, 24, 52, 84, 120]) {
        for (const side of sides) {
          const r = Object.assign(bubbleRect(it.x, it.y, it.w, it.h, side, extra), { w: it.w, h: it.h });
          if (!placed.some((q) => rectsOverlap(r, q, pad))) { pick = { ...r, side }; break; }
        }
        if (pick) break;
      }
      if (!pick) pick = Object.assign(bubbleRect(it.x, it.y, it.w, it.h, it.side), { w: it.w, h: it.h, side: it.side });
      placed.push(pick);
      out[it.id] = { left: pick.left, top: pick.top, side: pick.side };
    }
    return out;
  }

  const api = {
    LIVE_HORIZON_SEC,
    mod, kstSecondsOfDay, hourOf, formatClock, formatHM, formatDuration,
    kmhToMps, mpsToKmh, haversineMeters, averageSpeed, validateSpeeds,
    getSignalParams, signalStateAt, liveAdjustedParams, makeSignalModel,
    crossingWithModel, findCrossing, liveKey,
    kstDow, dayTypeOf, scheduleDirection, isActuatedDir, scheduleSegment, nextSegmentStart, scheduleHint,
    expectedWait, worstWait, compareSodOf,
    obsEvent, estimateCycle, estimateGreen, predictAnchor, anchorDiffSec, updateTrack,
    segmentEndAfter, chainFromTrack, pollIntervalFor,
    historyKey, historyEntryFromTrack, recordHistory, historyParams, buildHistoryExport,
    resolveRoutes, computeRoute, sortResults, computeAllRoutes, remainingRoute,
    orderSentence, compareOrders, orderCompareSentence, signalIdsToPoll,
    kstDateString, countForDate, addCallCount, canCallApi, pruneSamples, isStationary,
    speedGuidance, stabilizeGuidance, localXY, updateCrossingTrack,
    routeMinutes, routeSummary, cardOrder, chooseSelected, pathFromPosition,
    gpsNearRoute, placeBubbles, rectsOverlap,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GreenWalkCalc = api;
})(typeof window !== "undefined" ? window : globalThis);
