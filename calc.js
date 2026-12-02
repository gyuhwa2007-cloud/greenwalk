/*
 * GreenWalk 계산 로직 (화면과 분리된 순수 함수들)
 *
 * - 모든 시각은 "하루 중 초(sod, seconds of day, KST)" 숫자로 다룹니다.
 *   자정을 넘기면 86400 이상이 될 수 있고, 시간대(시) 조회 때만 24시간으로 감습니다.
 * - 속도는 m/s 입니다.
 * - test.html 에서 이 함수들을 직접 테스트합니다.
 */
(function (root) {
  "use strict";

  const DAY = 86400;
  const KST_OFFSET_SEC = 9 * 3600; // 한국은 서머타임이 없어 항상 UTC+9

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
   * 신호표에서 특정 횡단보도·방향·시간대의 신호 값을 찾습니다.
   * 그 시간대 값이 없으면 "가장 가까운 시간대"(자정을 넘는 거리도 고려) 값을 쓰고
   * estimated=true 로 표시합니다. 거리가 같으면 이른 시간대를 씁니다.
   * @returns {{params, hourUsed, estimated}} 또는 데이터가 전혀 없으면 null
   */
  function getSignalParams(table, crosswalkId, direction, hour) {
    const cw = (table.crosswalks || []).find((c) => String(c.id) === String(crosswalkId));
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

  /**
   * 횡단보도에 arriveSod 에 도착했을 때 언제 건너기 시작하는지 계산합니다.
   * 규칙: 초록불이고 남은 초록불 ≥ crossSec(횡단보도 길이 ÷ 속도) 이면 바로 건넘.
   *       아니면 다음 초록불까지 기다림. (뛰어서 건너는 경우는 없음 → 놓친 것으로 처리)
   * 기다리다 시간대(시)가 바뀌면 새 시간대의 신호 값으로 다시 계산합니다.
   */
  function findCrossing(table, crosswalkId, direction, arriveSod, crossSec) {
    let t = arriveSod;
    let estimated = false;
    const hoursUsed = new Set();
    let arrivalState = null;

    for (let i = 0; i < 500; i++) {
      const info = getSignalParams(table, crosswalkId, direction, hourOf(t));
      if (!info) {
        return { ok: false, error: "이 횡단보도·방향의 신호 데이터가 없습니다." };
      }
      if (info.estimated) estimated = true;
      hoursUsed.add(info.hourUsed);

      const st = signalStateAt(info.params, t);
      if (!arrivalState) arrivalState = st;

      if (st.isGreen && st.remaining + 1e-9 >= crossSec) {
        return {
          ok: true,
          crossStart: t,
          wait: t - arriveSod,
          estimated,
          hoursUsed: [...hoursUsed],
          arrivalState,
          // 도착 때 초록불이었지만 남은 시간이 모자라 보낸 경우
          missedShortGreen: arrivalState.isGreen && arrivalState.remaining + 1e-9 < crossSec,
        };
      }

      // 다음 후보 시각: 다음 초록불 시작 또는 다음 정시(시간대 변경) 중 이른 쪽
      const nextHourBoundary = (Math.floor(t / 3600) + 1) * 3600;
      t = Math.min(st.nextGreenStart, nextHourBoundary);
    }
    return { ok: false, error: "초록불 시간이 짧아 건널 수 없습니다(속도 또는 횡단보도 길이 확인)." };
  }

  /**
   * 경로 하나를 계산합니다.
   * @returns {{route, ok, steps, arriveSod, totalSec, totalWait, estimated, error}}
   */
  function computeRoute(route, table, speedMps, departSod) {
    let t = departSod;
    let totalWait = 0;
    let estimated = false;
    const steps = [];

    for (const seg of route.segments) {
      if (seg.type === "walk") {
        const d = readMeters(seg.distance_m);
        if (!(d >= 0)) {
          return { route, ok: false, error: `"${seg.label}" 거리가 비어 있습니다(config.js).` };
        }
        const dur = d / speedMps;
        steps.push({ type: "walk", label: seg.label, distance: d, start: t, duration: dur });
        t += dur;
      } else if (seg.type === "crosswalk") {
        const len = readMeters(seg.length_m);
        if (!(len > 0)) {
          return { route, ok: false, error: `"${seg.label}" 횡단보도 길이가 비어 있습니다(config.js).` };
        }
        const crossSec = len / speedMps;
        const r = findCrossing(table, seg.crosswalk_id, seg.direction, t, crossSec);
        if (!r.ok) return { route, ok: false, error: `${seg.label}: ${r.error}` };
        steps.push({
          type: "crosswalk",
          label: seg.label,
          crosswalkId: seg.crosswalk_id,
          direction: seg.direction,
          length: len,
          arrive: t,
          crossStart: r.crossStart,
          wait: r.wait,
          crossSec,
          estimated: r.estimated,
          hoursUsed: r.hoursUsed,
          arrivalState: r.arrivalState,
          missedShortGreen: r.missedShortGreen,
        });
        totalWait += r.wait;
        if (r.estimated) estimated = true;
        t = r.crossStart + crossSec;
      }
    }
    return {
      route, ok: true, steps,
      departSod, arriveSod: t, totalSec: t - departSod, totalWait, estimated,
    };
  }

  /** 모든 경로를 계산해서 도착이 빠른 순으로 정렬 (계산 실패한 경로는 맨 뒤) */
  function computeAllRoutes(routes, table, speedMps, departSod) {
    const results = routes.map((r) => computeRoute(r, table, speedMps, departSod));
    return results.sort((a, b) => {
      if (a.ok !== b.ok) return a.ok ? -1 : 1;
      if (!a.ok) return 0;
      return a.arriveSod - b.arriveSod;
    });
  }

  const api = {
    mod, kstSecondsOfDay, hourOf, formatClock, formatDuration,
    kmhToMps, mpsToKmh, haversineMeters, averageSpeed,
    getSignalParams, signalStateAt, findCrossing, computeRoute, computeAllRoutes,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GreenWalkCalc = api;
})(typeof window !== "undefined" ? window : globalThis);
