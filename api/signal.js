/*
 * GreenWalk 중간 서버 (Vercel Serverless Function)
 *
 *   GET /api/signal?ids=1179,21179,915      헤더: X-Access-Code: <비밀 코드>
 *
 * - T-Data 인증키는 환경 변수 TDATA_API_KEY 에서만 읽습니다. (코드·로그·응답에 절대 넣지 않음)
 * - 앱 비밀 코드는 환경 변수 APP_ACCESS_CODE 에서만 읽습니다.
 * - 응답은 보행신호만 간추린 값:
 *   { serverNow, signals: [ { id, observedAt, peds: { ET: { state, remainingSec } } } ] }
 */
"use strict";

const crypto = require("crypto");
const { parseIds, summarizeSignal } = require("../lib/tdata.js");

const TDATA_URL =
  "https://t-data.seoul.go.kr/apig/apiman-gateway/tapi/v2xSignalPhaseTimingFusionCurrentInfo/1.0";
const TIMEOUT_MS = 4000;

/** 길이 차이로 정보가 새지 않게 해시끼리 비교 */
function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function send(res, status, body, cache) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", cache || "no-store");
  res.end(JSON.stringify(body));
}

/** 교차로 하나 조회. 실패하면 이유를 밖으로 내보내지 않고 { ok:false } 만 */
async function fetchOne(id, apiKey) {
  const qs = new URLSearchParams({ apikey: apiKey, type: "json", itstId: String(id) });
  try {
    const r = await fetch(`${TDATA_URL}?${qs.toString()}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) return { ok: false, id, why: `status ${r.status}` };
    const data = summarizeSignal(await r.json(), id);
    return data ? { ok: true, id, data } : { ok: false, id, why: "no rows" };
  } catch (e) {
    // e.message 에 요청 주소(인증키 포함)가 들어갈 수 있으므로 이름만 남김
    return { ok: false, id, why: e && e.name ? e.name : "error" };
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return send(res, 405, { error: "GET 만 지원합니다." });
  }

  const accessCode = process.env.APP_ACCESS_CODE;
  const apiKey = process.env.TDATA_API_KEY;
  if (!accessCode || !apiKey) {
    return send(res, 500, { error: "서버 환경 변수가 설정되지 않았습니다." });
  }

  const given = req.headers["x-access-code"];
  if (typeof given !== "string" || !given || !safeEqual(given, accessCode)) {
    return send(res, 401, { error: "비밀 코드가 맞지 않습니다." });
  }

  const url = new URL(req.url, "http://localhost");
  const parsed = parseIds(url.searchParams.get("ids"));
  if (!parsed.ok) return send(res, 400, { error: parsed.error });

  const results = await Promise.all(parsed.ids.map((id) => fetchOne(id, apiKey)));
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    // 로그에는 교차로 id 와 짧은 이유만 (인증키·원본 주소 없음)
    console.warn("T-Data 조회 실패:", failed.map((r) => `${r.id}(${r.why})`).join(", "));
  }
  if (failed.length === results.length) {
    return send(res, 502, { error: "신호 정보를 가져오지 못했습니다." });
  }

  res.setHeader("Vary", "X-Access-Code");
  return send(res, 200, {
    serverNow: Date.now(),
    signals: results.map((r) => (r.ok ? r.data : { id: r.id, error: "unavailable" })),
  }, "s-maxage=2");
};
