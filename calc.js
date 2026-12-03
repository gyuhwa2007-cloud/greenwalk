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

  /**
   * 횡단보도 하나의 "신호 모델". 시각 t 에 어떤 신호 값을 쓸지 정합니다.
   *  - 실시간 값이 있으면: 관측 시각부터 LIVE_HORIZON_SEC 동안은 실시간으로 맞춘 위상
   *  - 그 밖에는 신호표(시간대별) 값
   * 화면의 카운트다운(0이 되면 상태 바뀜)도 이 모델로 계산합니다.
   * @returns 모델 객체 { paramsAt(t), stateAt(t) } — 신호표에 이 횡단보도가 없으면 null
   */
  function makeSignalModel(table, crosswalkId, direction, live, opts) {
    const horizon = (opts && opts.horizonSec) || LIVE_HORIZON_SEC;
    const liveOk = isUsableLive(live);
    let liveParams = null;
    let liveEstimated = false;
    if (liveOk) {
      const base = getSignalParams(table, crosswalkId, direction, hourOf(live.sod));
      if (base) {
        liveParams = liveAdjustedParams(base.params, live);
        liveEstimated = base.estimated;
      }
    }
    // 신호표에 전혀 없으면 모델을 만들 수 없음
    if (!liveParams && !getSignalParams(table, crosswalkId, direction, 0)) return null;

    function paramsAt(t) {
      if (liveParams && t >= live.sod - 1 && t < live.sod + horizon) {
        return { params: liveParams, estimated: liveEstimated, source: "live",
          until: live.sod + horizon };
      }
      const info = getSignalParams(table, crosswalkId, direction, hourOf(t));
      if (!info) return null;
      let until = (Math.floor(t / 3600) + 1) * 3600; // 다음 정시에 시간대가 바뀜
      if (liveParams && t < live.sod - 1) until = Math.min(until, live.sod - 1);
      return { params: info.params, estimated: info.estimated, source: "table",
        hourUsed: info.hourUsed, until };
    }

    function stateAt(t) {
      const p = paramsAt(t);
      if (!p) return null;
      return Object.assign(signalStateAt(p.params, t), {
        estimated: p.estimated, source: p.source,
      });
    }

    return { paramsAt, stateAt, hasLive: !!liveParams };
  }

  /**
   * 모델로 "언제 건너기 시작하는지" 계산합니다.
   * 규칙: 초록불이고 남은 초록불 ≥ need(건너는 시간 + 여유) 이면 바로 건넘.
   *       아니면 다음 초록불까지 기다림. (뛰어서 건너는 경우는 없음 → 놓친 것으로 처리)
   * 신호 값이 바뀌는 경계(정시, 실시간 유효 끝)를 넘으면 새 값으로 다시 계산합니다.
   */
  function crossingWithModel(model, arriveSod, need) {
    let t = arriveSod;
    let estimated = false;
    let usedLive = false;
    const hoursUsed = new Set();
    let arrivalState = null;

    for (let i = 0; i < 500; i++) {
      const p = model.paramsAt(t);
      if (!p) return { ok: false, error: "이 횡단보도·방향의 신호 데이터가 없습니다." };
      if (p.estimated) estimated = true;
      if (p.source === "live") usedLive = true;
      if (p.hourUsed !== undefined) hoursUsed.add(p.hourUsed);

      const st = signalStateAt(p.params, t);
      if (!arrivalState) arrivalState = st;

      if (st.isGreen && st.remaining + 1e-9 >= need) {
        return {
          ok: true,
          crossStart: t,
          wait: t - arriveSod,
          estimated,
          source: usedLive ? "live" : "table",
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
   * opts: { marginSec (기본 0), live: { "id:DIR": 실시간 관측값 } }
   * @returns {{route, ok, steps, arriveSod, totalSec, totalWait, estimated, usedLive, error}}
   */
  function computeRoute(route, table, speedMps, departSod, opts) {
    const o = opts || {};
    const margin = o.marginSec || 0;
    let t = departSod;
    let totalWait = 0;
    let estimated = false;
    let usedLive = false;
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
        const live = o.live ? o.live[liveKey(seg.crosswalk_id, seg.direction)] : null;
        const r = findCrossing(table, seg.crosswalk_id, seg.direction, t, crossSec,
          { marginSec: margin, live });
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
          hoursUsed: r.hoursUsed,
          arrivalState: r.arrivalState,
          missedShortGreen: r.missedShortGreen,
        });
        totalWait += r.wait;
        if (r.estimated) estimated = true;
        if (r.source === "live") usedLive = true;
        t = r.crossStart + crossSec;
      }
    }
    return {
      route, ok: true, steps,
      departSod, arriveSod: t, totalSec: t - departSod, totalWait, estimated, usedLive,
    };
  }

  /** 결과 정렬: 도착이 빠른 순, 계산 실패한 경로는 맨 뒤 */
  function sortResults(results) {
    return results.slice().sort((a, b) => {
      if (a.ok !== b.ok) return a.ok ? -1 : 1;
      if (!a.ok) return 0;
      return a.arriveSod - b.arriveSod;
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
    const diff = a.arriveSod - b.arriveSod;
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
  function signalIdsToPoll(results, best, walking) {
    if (walking) {
      const next = best && best.ok ? best.steps.find((s) => s.type === "crosswalk") : null;
      return next ? [Number(next.crosswalkId)] : [];
    }
    const ids = new Set();
    for (const r of results || []) {
      if (!r.ok) continue;
      for (const s of r.steps) if (s.type === "crosswalk") ids.add(Number(s.crosswalkId));
    }
    return [...ids].sort((a, b) => a - b);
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

    // 1. 평소 속도: 도착하자마자 건널 수 있으면
    const tN = now + D / vN;
    const cN = crossingWithModel(p.model, tN, need);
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
      if (cF.ok && cF.crossStart < cN.crossStart - 0.5) {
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
   * cw.axis: 건너는 방향. "ew" = 동↔서로 건넘(강서로 횡단), "ns" = 남↔북으로 건넘(옆길 횡단)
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

  const api = {
    LIVE_HORIZON_SEC,
    mod, kstSecondsOfDay, hourOf, formatClock, formatHM, formatDuration,
    kmhToMps, mpsToKmh, haversineMeters, averageSpeed, validateSpeeds,
    getSignalParams, signalStateAt, liveAdjustedParams, makeSignalModel,
    crossingWithModel, findCrossing, liveKey,
    resolveRoutes, computeRoute, sortResults, computeAllRoutes, remainingRoute,
    orderSentence, compareOrders, orderCompareSentence, signalIdsToPoll,
    kstDateString, countForDate, addCallCount, canCallApi, pruneSamples, isStationary,
    speedGuidance, stabilizeGuidance, localXY, updateCrossingTrack,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GreenWalkCalc = api;
})(typeof window !== "undefined" ? window : globalThis);
