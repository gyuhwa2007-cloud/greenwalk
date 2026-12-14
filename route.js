/*
 * 이 파일이 하는 일: 경로 계산·비교 (화면과 분리된 순수 함수, window.GreenWalkCalc 에 붙음)
 *  - 경로 A, B-1, B-2, C, D, E 를 횡단보도 대기까지 넣어 계산하고, 정보 없음은 최악 대기로 비교해 정렬
 *  - 건넌 뒤 남은 경로, 실시간으로 부를 교차로, 카드·말풍선에 쓸 값, 카드 순서·선택 경로
 */
(function (root) {
  "use strict";
  const C = (root.GreenWalkCalc = root.GreenWalkCalc || {});

  /** sod → "HH:MM" (분 단위, 올림 — 도착 시각을 일찍 말하지 않도록) */
  function formatHM(sod) {
    const s = Math.ceil(C.mod(sod, 86400) / 60) * 60;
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
   * 경로 하나를 계산합니다. 횡단보도가 여러 개면 앞 횡단보도의 대기 시간까지 반영해 다음 도착 시각을 계산.
   * opts: { modelFor(id, dir): 신호 모델(signal.js makeSignalModel), marginSec (기본 0),
   *         worst: 신호 정보 없는 횡단보도를 최악 대기로 계산 (보통은 직접 주지 않음) }
   * 신호 정보 없는 횡단보도가 있으면(unreliable) 최악 대기로 한 번 더 계산해 worstArriveSod 에 넣습니다.
   * 경로 비교(정렬)는 compareSod(= worstArriveSod)로, 화면의 도착 시각(arriveSod)은 평균 대기 기준입니다.
   * @returns {{route, ok, steps, departSod, arriveSod, worstArriveSod, compareSod, totalSec, totalWait, unreliable, error}}
   */
  function computeRoute(route, speedMps, departSod, opts) {
    const o = opts || {};
    const margin = o.marginSec || 0;
    let t = departSod;
    let totalWait = 0;
    let unreliable = false;
    const steps = [];

    for (const seg of route.segments) {
      if (seg.type === "walk") {
        const d = readMeters(seg.distance_m);
        if (!(d >= 0)) {
          return { route, ok: false, error: `"${seg.label}" 거리가 비어 있습니다(config.js).` };
        }
        const dur = d / speedMps;
        steps.push({ type: "walk", label: seg.label, distance: d, start: t, duration: dur, fromGps: !!seg.fromGps });
        t += dur;
      } else if (seg.type === "crosswalk") {
        const len = readMeters(seg.length_m);
        if (!(len > 0)) {
          return { route, ok: false, error: `"${seg.label}" 횡단보도 길이가 비어 있습니다(config.js).` };
        }
        const crossSec = len / speedMps;
        const r = C.crossingWithModel(o.modelFor(seg.crosswalk_id, seg.direction), t, crossSec + margin, { worst: o.worst });
        if (!r.ok) return { route, ok: false, error: `${seg.label}: ${r.error}` };
        steps.push({
          type: "crosswalk", key: seg.key, label: seg.label, short: seg.short || seg.label,
          crosswalkId: seg.crosswalk_id, direction: seg.direction, length: len,
          arrive: t, crossStart: r.crossStart, wait: r.wait, crossSec,
          source: r.source, unreliable: !!r.unreliable, unknownTime: !!r.unknownTime, estimate: !!r.estimate,
          arrivalState: r.arrivalState, missedShortGreen: r.missedShortGreen,
        });
        totalWait += r.wait;
        if (r.unreliable) unreliable = true;
        t = r.crossStart + crossSec;
      }
    }
    let worstArriveSod = t;
    if (unreliable && !o.worst) {
      const w = computeRoute(route, speedMps, departSod, Object.assign({}, o, { worst: true }));
      if (w.ok) worstArriveSod = w.arriveSod;
    }
    return {
      route, ok: true, steps,
      departSod, arriveSod: t, worstArriveSod, compareSod: worstArriveSod,
      totalSec: t - departSod, totalWait, unreliable,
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
      distanceToNext = C.haversineMeters(pos.lat, pos.lon, target.lat, target.lon) * f;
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

  /**
   * 집 출발 기준(안내 전·GPS 가 경로 밖) 경로의 첫 걷기 구간 거리를 골목길 기준으로 바꿈:
   *  첫 걷기 = 고른 골목길 거리(legM, 지나침 포함) + 경로 선에서 시작점 → 첫 횡단보도 끝까지 (config 손입력 distance_m 대신)
   *  첫 구간이 걷기가 아니거나(이미 횡단보도를 건넘), legM 이 없으면(골목길 못 받음) 그대로
   * @returns 새 route (segments 복사) 또는 받은 route 그대로
   */
  function withHomeLeg(route, legM, crosswalks) {
    if (!route || !Number.isFinite(legM)) return route;
    const segs = route.segments || [];
    const wi = segs.findIndex((s) => s.type === "walk"), ci = segs.findIndex((s) => s.type === "crosswalk");
    if (wi !== 0 || (ci !== -1 && ci < wi) || segs[0].fromGps) return route;
    const d = C.configLegDiff(route, legM, crosswalks);
    if (!d) return route;
    const out = segs.map((s) => ({ ...s }));
    out[0].distance_m = d.mineM;
    out[0].fromLeg = true;
    return { ...route, segments: out };
  }

  /**
   * 실시간 신호를 불러올 교차로 id 목록 (T-Data 호출 횟수를 줄이기 위해 필요한 것만).
   *  - 걷는 중(walking=true): 선택한 경로의 "다음 횡단보도" 교차로 하나만
   *  - 결과 보기: 아직 쓸 수 있는 경로들의 남은 횡단보도 교차로 (중복 제거, 최대 maxIds=5곳)
   *  - 남은 횡단보도가 없으면 빈 목록 → 호출하지 않음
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

  // ───────────────────────── 카드 · 말풍선 · 선택 ─────────────────────────

  /**
   * 경로 카드·말풍선에 쓸 값 (글로 쓴 경로 설명은 넣지 않음: 시간·도착·횡단보도 수·신호 대기만)
   * @returns {{id, title, bubble, minutes, minutesText, arriveText, crosswalks, waitText, metaText, noinfo, homeBased}}
   */
  function routeSummary(result, isBest) {
    const min = Math.max(1, Math.round((result.totalSec || 0) / 60)); // 최소 1분
    const title = isBest ? "추천" : result.route.name;
    const cws = (result.steps || []).filter((s) => s.type === "crosswalk").length;
    const arriveText = `${result.unreliable ? "약 " : ""}${formatHM(result.arriveSod)} 도착`;
    const wait = formatDuration(result.totalWait || 0);
    return {
      id: result.route.id,
      title,
      bubble: `${title} ${min}분`,
      minutes: min,
      minutesText: `${min}분`,
      arriveText,
      crosswalks: cws,
      waitText: `신호 대기 ${wait}`,
      // 카드 한 줄: "17:38 도착 · 신호 횡단보도 2 · 대기 1분 13초" (신호 없는 횡단보도는 걷기 구간에 들어 있음)
      metaText: `${arriveText} · 신호 횡단보도 ${cws} · 대기 ${wait}`,
      noinfo: !!result.unreliable,
      // 상태만 받고 신호표와 달라 남은 시간을 모르는 횡단보도가 있음 → 카드 태그 "신호 시간 모름"
      unknownTime: (result.steps || []).some((s) => s.unknownTime),
      // 신호표의 채운(추정) 구간으로 계산한 횡단보도가 있음 → 카드 태그 "추정 포함"
      estimate: (result.steps || []).some((s) => s.estimate),
      homeBased: !!result.homeBased,   // GPS 대신 config 거리(집 출발 기준)로 계산
    };
  }

  /** 경로 전체 걷는 거리(m): 걷기 구간 + 횡단보도 길이 (config 거리 기준) */
  function routeDistanceM(route) {
    return (route && route.segments || []).reduce((sum, s) =>
      sum + (s.type === "crosswalk" ? Number(s.length_m) || 0 : Number(s.distance_m) || 0), 0);
  }

  /**
   * "출발하기" 화면의 추천 경로: 붙잡아 두기(5초·8초) 없이 늘 비교 시각(최악 대기 기준 도착)이 가장 빠른 경로.
   *  같으면(1초 안) 신호 정보가 다 있는 경로 → 걷는 거리가 짧은 경로.
   *  모든 경로에 "정보 없음"이 있으면 allNoinfo = true, 걷는 거리가 가장 짧은 경로를 추천.
   * @returns {{ best: result|null, allNoinfo: boolean }}
   */
  function pickDeparture(results) {
    const ok = (results || []).filter((r) => r.ok && !r.invalid);
    if (!ok.length) return { best: null, allNoinfo: false };
    const dist = (r) => routeDistanceM(r.route);
    if (ok.every((r) => r.unreliable)) {
      return { best: ok.slice().sort((a, b) => dist(a) - dist(b) || compareSodOf(a) - compareSodOf(b))[0], allNoinfo: true };
    }
    const best = ok.slice().sort((a, b) => {
      const d = Math.round(compareSodOf(a)) - Math.round(compareSodOf(b));
      if (d) return d;
      if (!!a.unreliable !== !!b.unreliable) return a.unreliable ? 1 : -1;
      return dist(a) - dist(b);
    })[0];
    return { best, allNoinfo: false };
  }


  /**
   * 집 → 시작점 골목길 하나의 시간 = 걷는 거리 ÷ 평소 속도 + 지나는 신호 횡단보도 대기
   *  대기: 그 횡단보도에 닿는 시각(지금 + 걸린 시간) 기준 예측, 신호 정보 없는 시간대면 최악 대기(주기 − 초록)
   *  crossings: C.legCrossings 결과. "nodata"(신호등 있는데 신호표에 없음)·"plain"(신호등 없음) 은 대기 0
   *  o = { speedMps, nowSod, marginSec, modelFor(id, dir) } (modelFor 가 없으면 신호 횡단보도도 대기 0 + nodata 로 셈)
   * @returns {{distM, walkSec, waitSec, totalSec, signals, worstUsed, noData, plain}}
   */
  function legTiming(line, crossings, crosswalks, o) {
    const distM = C.lineLengthM(line);
    const v = o.speedMps;
    const walkSec = distM / v;
    let waitSec = 0, signals = 0, worstUsed = 0, noData = 0, plain = 0;
    for (const x of crossings || []) {
      if (x.kind === "plain") { plain++; continue; }
      const cw = x.kind === "signal" ? crosswalks[x.key] : null;
      if (!cw || !o.modelFor) { noData++; continue; }
      const need = (Number(cw.length_m) || 0) / v + (o.marginSec || 0);
      const r = C.crossingWithModel(o.modelFor(cw.crosswalk_id, cw.direction), o.nowSod + x.alongM / v + waitSec, need, { worst: true });
      if (!r.ok) { noData++; continue; }
      signals++;
      if (r.source === "none") worstUsed++;
      waitSec += r.wait;
    }
    return { distM: Math.round(distM), walkSec: Math.round(walkSec), waitSec: Math.round(waitSec),
      totalSec: Math.round(walkSec + waitSec), signals, worstUsed, noData, plain };
  }

  /** 카드 순서: 추천 경로가 맨 앞, 나머지는 (비교 기준) 빠른 순. 쓸 수 없는(invalid) 경로는 뺌 */
  function cardOrder(results, bestId) {
    const list = sortResults(results.filter((r) => !r.invalid));
    const i = list.findIndex((r) => r.ok && r.route.id === bestId);
    if (i > 0) list.unshift(list.splice(i, 1)[0]);
    return list;
  }

  /** 지금 선택된 경로 id: 사람이 고른 경로(manualId)가 계산 가능하면 그것, 아니면 추천 경로 */
  function chooseSelected(results, bestId, manualId) {
    if (manualId && results.some((r) => r.ok && r.route.id === manualId)) return manualId;
    return bestId || null;
  }

  Object.assign(C, {
    formatHM, formatDuration, resolveRoutes, computeRoute, compareSodOf, sortResults,
    remainingRoute, withHomeLeg, signalIdsToPoll, routeSummary, cardOrder, chooseSelected, routeDistanceM, pickDeparture, legTiming,
  });
})(typeof window !== "undefined" ? window : globalThis);
