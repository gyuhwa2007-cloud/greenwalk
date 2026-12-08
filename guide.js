/*
 * 이 파일이 하는 일: 걷는 속도와 속도 안내 (화면과 분리된 순수 함수, window.GreenWalkCalc 에 붙음)
 *  - 속도 단위 바꾸기·평균·검사(평소 / 빠른 걸음)
 *  - 다음 횡단보도에 맞춘 "조금 빨리 / 천천히 / 그대로" 안내와 오락가락 방지. "뛰세요"는 절대 만들지 않음
 */
(function (root) {
  "use strict";
  const C = (root.GreenWalkCalc = root.GreenWalkCalc || {});

  function kmhToMps(kmh) { return kmh / 3.6; }
  function mpsToKmh(mps) { return mps * 3.6; }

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

    // 신호 정보가 없으면(신호표 구간 밖·감응식) 빨리/천천히 안내를 하지 않음
    const NOINFO = { kind: "noinfo", tone: "gray", text: "신호 정보 없음 – 신호 보고 건너세요" };
    const tN = now + D / vN;
    if (p.model.stateAt(now).source === "none" || p.model.stateAt(tN).source === "none") return NOINFO;

    // 1. 평소 속도: 도착하자마자 건널 수 있으면
    const cN = C.crossingWithModel(p.model, tN, need);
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
      const cF = C.crossingWithModel(p.model, tF, need);
      if (cF.ok && !cF.unreliable && cF.crossStart < cN.crossStart - 0.5) {
        // 그 초록불을 놓치지 않는 가장 늦은 도착 시각 → 필요한 최소 속도
        const latest = cF.crossStart + p.model.stateAt(cF.crossStart).remaining - need;
        const req = latest > now ? D / (latest - now) : vF;
        const kmh = roundUp1(mpsToKmh(Math.min(vF, Math.max(vN, req))));
        return { kind: "faster", tone: "green", text: `조금 빨리 걸으세요 (약 ${kmh}km/h)`,
          speedKmh: kmh, arriveSod: tF };
      }
    }

    // 3. 다음 초록불 시작에 맞추기
    const G = cN.crossStart;
    const waitSec = G - tN;
    const slowKmh = mpsToKmh(G > now ? D / (G - now) : 0);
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

  /** 안내 종류 → 소리로 읽을 짧은 말 (뛰라는 말은 없음). 읽지 않는 종류면 null */
  function voiceText(g) {
    if (!g) return null;
    switch (g.kind) {
      case "faster": return "조금 빨리 걸으세요";
      case "slower": return "천천히 가세요";
      case "keep": return "그대로 가세요";
      case "wait": return `신호 대기, 약 ${Math.max(10, Math.round((g.waitSec || 0) / 10) * 10)}초`;
      default: return null;
    }
  }

  /**
   * 안내가 바뀌었을 때만 말하고 진동 (같은 안내를 되풀이하지 않음)
   * prevKind: 지난번 말한 안내 종류(처음엔 null), g: 지금 보이는 안내
   * @returns {{ kind, text, vibrate } | null} — 바뀌지 않았거나 읽을 말이 없으면 null
   */
  function voiceCue(prevKind, g) {
    if (!g || g.kind === prevKind) return null;
    const text = voiceText(g);
    if (!text) return { kind: g.kind, text: null, vibrate: null };
    return { kind: g.kind, text, vibrate: g.kind === "faster" ? [180, 120, 180] : [180] };
  }

  Object.assign(C, { kmhToMps, mpsToKmh, averageSpeed, validateSpeeds, speedGuidance, stabilizeGuidance, voiceText, voiceCue });
})(typeof window !== "undefined" ? window : globalThis);
