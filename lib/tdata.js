/*
 * T-Data 실시간 신호 응답을 앱이 쓰는 "보행신호만" 모양으로 간추립니다.
 * - 서버(api/signal.js)와 테스트(test.html)가 같이 씁니다. 네트워크 호출은 없습니다.
 * - 이 파일에는 인증키나 주소 같은 비밀 값이 없습니다.
 *
 * T-Data 응답(JSON 배열, camelCase) 예:
 *   { itstId: "1179", trsmUtcTime: 1764460800000,
 *     etPdsgRmdrCs: 253, etPdsgStatNm: "stop-And-Remain", ... }
 *   …PdsgRmdrCs 는 0.1초 단위 잔여시간.
 *   빨간불(stop-And-Remain) → 초록불까지 남은 시간
 *   초록불(protected-/permissive-Movement-Allowed, protected-/permissive-clearance) → 초록불 끝까지 남은 시간
 *
 * 간추린 모양: { id, observedAt, peds: { ET: { state: "green"|"red"|"unknown", remainingSec } } }
 */
(function (root) {
  "use strict";

  const PED_DIRS = ["nt", "et", "st", "wt", "ne", "se", "sw", "nw"];
  const GREEN = ["protected-movement-allowed", "permissive-movement-allowed", "protected-clearance", "permissive-clearance"];
  const RED = ["stop-and-remain"];
  const MAX_IDS = 5;

  /** 상태 이름 → "green" | "red" | "unknown" (대소문자 무시) */
  function pedState(statNm) {
    const s = String(statNm == null ? "" : statNm).trim().toLowerCase();
    if (GREEN.includes(s)) return "green";
    if (RED.includes(s)) return "red";
    return "unknown";
  }

  /** 0.1초 단위 → 초. 숫자가 아니거나 음수, 3000(300초) 이상("모름", J2735 36001)은 null */
  function csToSec(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    // 3000(=300초) 이상은 "모름" (J2735 36001 등) → 남은 시간은 버리고 상태만 씀
    if (!Number.isFinite(n) || n < 0 || n >= 3000) return null;
    return Math.round(n) / 10;
  }

  /** 응답 본문에서 행(row) 배열 꺼내기. 배열이 아니면 객체 안의 첫 배열, 그것도 없으면 단일 행 */
  function toRows(body) {
    if (Array.isArray(body)) return body;
    if (body && typeof body === "object") {
      for (const v of Object.values(body)) if (Array.isArray(v)) return v;
      if ("itstId" in body) return [body];
    }
    return [];
  }

  /**
   * 한 교차로의 T-Data 응답 → 간추린 보행신호.
   * 같은 교차로 행이 여러 개면 가장 최근(trsmUtcTime 최대) 행을 씁니다.
   * @returns 간추린 객체, 해당 교차로 행이 없으면 null
   */
  function summarizeSignal(body, id) {
    const rows = toRows(body).filter((r) => r && typeof r === "object" &&
      (r.itstId === undefined || String(r.itstId) === String(id)));
    if (!rows.length) return null;
    const row = rows.reduce((a, b) =>
      (Number(b.trsmUtcTime) || 0) > (Number(a.trsmUtcTime) || 0) ? b : a);

    const peds = {};
    for (const d of PED_DIRS) {
      const stat = row[`${d}PdsgStatNm`];
      const rem = row[`${d}PdsgRmdrCs`];
      if ((stat === undefined || stat === null) && (rem === undefined || rem === null)) continue;
      peds[d.toUpperCase()] = { state: pedState(stat), remainingSec: csToSec(rem) };
    }
    const t = Number(row.trsmUtcTime);
    return { id: Number(id), observedAt: Number.isFinite(t) && t > 0 ? t : null, peds };
  }

  /**
   * ids 쿼리 검사: 숫자만, 쉼표로 구분, 1~5개, 중복 제거 후 정렬(같은 요청이 같은 캐시를 쓰도록)
   * @returns {{ok:true, ids:number[]}} 또는 {{ok:false, error}}
   */
  function parseIds(raw) {
    const s = Array.isArray(raw) ? raw.join(",") : String(raw == null ? "" : raw);
    const parts = s.split(",").map((x) => x.trim()).filter((x) => x !== "");
    if (!parts.length) return { ok: false, error: "ids 가 필요합니다." };
    if (!parts.every((x) => /^\d{1,10}$/.test(x))) return { ok: false, error: "ids 는 숫자만 쓸 수 있습니다." };
    const ids = [...new Set(parts.map(Number))].sort((a, b) => a - b);
    if (ids.length > MAX_IDS) return { ok: false, error: `ids 는 최대 ${MAX_IDS}개입니다.` };
    return { ok: true, ids };
  }

  const api = { PED_DIRS, MAX_IDS, pedState, csToSec, toRows, summarizeSignal, parseIds };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GreenWalkTData = api;
})(typeof window !== "undefined" ? window : globalThis);
