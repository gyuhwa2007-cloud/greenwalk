/*
 * 이 파일이 하는 일: 거리·좌표 계산과 GPS 판단 (화면과 분리된 순수 함수, window.GreenWalkCalc 에 붙음)
 *  - 두 좌표 거리, GPS 가 경로 1.5km 안인지, 지도 선(현재 위치부터), 횡단보도를 건넜는지, 제자리인지
 *  - 지도 말풍선이 서로·신호 표시와 겹치지 않는 자리 고르기 (화면 픽셀 좌표)
 */
(function (root) {
  "use strict";
  const C = (root.GreenWalkCalc = root.GreenWalkCalc || {});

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

  /** 기준점(lat0, lon0)에서 (lat, lon)까지 동(x)·북(y) 방향 거리(m) */
  function localXY(lat, lon, lat0, lon0) {
    const y = (lat - lat0) * 111320;
    const x = (lon - lon0) * 111320 * Math.cos((lat0 * Math.PI) / 180);
    return { x, y };
  }

  // ───────────────────────── GPS 를 경로 계산에 쓸지 · 지도 선 ─────────────────────────

  /**
   * GPS 위치를 이 경로 계산에 쓸지: 경로 첫 지점(강서로 도착 지점)에서 maxM(기본 1.5km) 이내일 때만.
   * 더 멀면(예: 집에서 앱을 켬) GPS 거리 대신 config 거리로 계산("집 출발 기준"), 점선도 안 그림.
   */
  function gpsNearRoute(path, pos, maxM) {
    if (!pos || !Array.isArray(path) || !path.length) return false;
    return haversineMeters(pos.lat, pos.lon, path[0][0], path[0][1]) <= (maxM || 1500);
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

  // ───────────────────────── 횡단보도를 건넜는지 (GPS) ─────────────────────────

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
    // 건너는 방향: 양 끝(ends)이 있으면 그 방향(비스듬한 길도 맞음), 없으면 axis (ew = 동서, ns = 남북)
    let ux = cw.axis === "ns" ? 0 : 1, uy = cw.axis === "ns" ? 1 : 0;
    if (Array.isArray(cw.ends) && cw.ends.length === 2) {
      const e0 = localXY(cw.ends[0][0], cw.ends[0][1], cw.lat, cw.lon), e1 = localXY(cw.ends[1][0], cw.ends[1][1], cw.lat, cw.lon);
      const L = Math.hypot(e1.x - e0.x, e1.y - e0.y);
      if (L > 1) { ux = (e1.x - e0.x) / L; uy = (e1.y - e0.y) / L; }
    }
    const along = x * ux + y * uy;
    const perp = -x * uy + y * ux;
    const edge = Math.max(4, Math.min(10, (Number(cw.length_m) || 20) / 4));
    let side = 0;
    if (Math.abs(perp) <= band) side = along >= edge ? 1 : along <= -edge ? -1 : 0;
    const prevSide = track && track.side ? track.side : 0;
    if (Math.abs(perp) > band * 2) return { side: 0, crossed: false }; // 멀리 벗어나면 초기화
    if (side !== 0 && prevSide !== 0 && side !== prevSide) return { side, crossed: true };
    return { side: side !== 0 ? side : prevSide, crossed: false };
  }

  // ───────────────────────── 제자리에 있는지 (실시간 요청 쉬기) ─────────────────────────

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

  // ───────────────────────── 지도 말풍선 자리 (화면 픽셀) ─────────────────────────

  const BUBBLE_SIDES = ["e", "w", "ne", "nw", "se", "sw", "n", "s"];

  /** 기준점 (x, y) 의 side 쪽에 놓은 w×h 말풍선의 왼쪽 위 (extra 만큼 더 떨어뜨림) */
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

  /**
   * 지도 말풍선이 서로(그리고 신호 표시와) 겹치지 않게 놓을 자리를 고릅니다.
   * items: [{ id, x, y, w, h, side }] — (x, y) = 기준점, side = 먼저 해 볼 방향. 앞에 있는 것부터 자리를 잡음
   * obstacles: [{ left, top, w, h }] — 피해야 할 것(신호 표시 등)
   * @returns { id: { left, top, side } } — 말풍선 왼쪽 위 (화면 좌표)
   */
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

  // ───────────────────────── 집 위치 (휴대폰 안에서만 씀) ─────────────────────────

  /** 집 좌표 검사 → {lat, lon} (소수 6자리) 또는 null. 주소 글자는 받지 않음 */
  function cleanHome(v) {
    if (!v || !Number.isFinite(Number(v.lat)) || !Number.isFinite(Number(v.lon))) return null;
    const lat = Number(v.lat), lon = Number(v.lon);
    if (lat < 33 || lat > 39 || lon < 124 || lon > 132) return null; // 대한민국 밖이면 잘못된 값
    return { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
  }

  /**
   * 집(또는 1.5km 안의 GPS 위치) → 경로 첫 지점 점선의 시작점.
   * GPS 가 경로 첫 지점 maxM 안이면 GPS, 아니면 집, 둘 다 없으면 null
   */
  function dashOrigin(home, pos, path, maxM, homeRadiusM) {
    // 집에서 100m 안이면 GPS 가 아니라 "집"으로 봄 (집 → 시작점 골목길 선을 씀)
    const atHome = home && pos && haversineMeters(pos.lat, pos.lon, home.lat, home.lon) <= (homeRadiusM || 100);
    if (pos && !atHome && gpsNearRoute(path, pos, maxM)) return { lat: pos.lat, lon: pos.lon, from: "gps" };
    if (home) return { lat: home.lat, lon: home.lon, from: "home" };
    return null;
  }

  // ── 집 → 경로 시작점 골목길 (OSRM 도보 길찾기, 집 저장 때 한 번 받아 localStorage 에만) ──
  const r6 = (x) => Math.round(Number(x) * 1e6) / 1e6;
  /** 저장된 시작점 좌표와 지금 config 시작점 좌표가 같은지 (POINTS 를 고치면 달라짐 → 다시 받기) */
  function sameStart(a, b) {
    return Array.isArray(a) && Array.isArray(b) && Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;
  }
  function sameHome(a, b) { return !!a && !!b && r6(a.lat) === r6(b.lat) && r6(a.lon) === r6(b.lon); }
  /** OSRM 도보 길찾기 주소: 좌표만 (lon,lat;lon,lat) */
  function osrmFootUrl(home, start) {
    return "https://routing.openstreetmap.de/routed-foot/route/v1/foot/" +
      `${Number(home.lon).toFixed(6)},${Number(home.lat).toFixed(6)};${Number(start[1]).toFixed(6)},${Number(start[0]).toFixed(6)}` +
      "?overview=full&geometries=geojson";
  }
  /** OSRM 응답 → [[lat, lon], ...] (GeoJSON 은 [lon, lat] 순서). 이상하면 null */
  function parseOsrmLine(body) {
    const r = body && body.code === "Ok" && Array.isArray(body.routes) ? body.routes[0] : null;
    const c = r && r.geometry && r.geometry.coordinates;
    if (!Array.isArray(c)) return null;
    const pts = c.filter((q) => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1])).map((q) => [r6(q[1]), r6(q[0])]);
    return pts.length >= 2 ? pts : null;
  }
  /**
   * 강서로 서쪽 인도선(점들을 이은 선, 대략 남북 방향)에서 위도 lat 일 때의 경도.
   * 선 범위 밖이면 가장 가까운 끝 점의 경도. sidewalk 가 숫자면 그 경도의 곧은 남북 선 (예전 방식)
   */
  function sidewalkLonAt(sidewalk, lat) {
    if (Number.isFinite(sidewalk)) return sidewalk;
    const sw = sidewalk;
    let best = null, bestD = Infinity;
    for (let i = 0; i < sw.length - 1; i++) {
      const a = sw[i], b = sw[i + 1];
      const lo = Math.min(a[0], b[0]), hi = Math.max(a[0], b[0]);
      if (lat >= lo && lat <= hi) return hi === lo ? (a[1] + b[1]) / 2 : a[1] + (b[1] - a[1]) * ((lat - a[0]) / (b[0] - a[0]));
    }
    for (const q of sw) { const d = Math.abs(q[0] - lat); if (d < bestD) { bestD = d; best = q; } }
    return best ? best[1] : NaN;
  }
  /**
   * 골목길 선 정리 (그릴 때마다 적용, 저장된 선도 그대로 정리됨):
   * OSRM 은 끝점을 강서로 차도 가운데로 잡아 선이 차도 안으로 들어갔다 꺾이므로
   *  1. 집(강서로 서쪽)에서 출발해 서쪽 인도선(점들을 이은 선)에 처음 닿는 곳에서 끊음 (안 닿으면 가장 가까워진 점에서)
   *  2. 거기서 인도선(그 사이 점들)을 따라 경로 시작점까지 이음 → 마지막 점 = 시작점
   *  3. 앞뒤로 되돌아가는 짧은 꺾임(30m 이하)을 지움
   * 집이 인도선 동쪽이면(이 앱의 집이 아님) 손대지 않음
   * line: [[lat, lon], ...] (집 → 시작점), start: [lat, lon],
   * sidewalk: 서쪽 인도선 [[lat, lon], ...] (config GANGSEO_SIDEWALK_W) 또는 경도 숫자
   */
  function cleanLeg(line, start, sidewalk, opts) {
    return cleanLegInfo(line, start, sidewalk, opts).line;
  }
  /**
   * cleanLeg 와 같고, 끊은 곳(cut)과 "지나침"도 알려 줌:
   *  overshootM = 끊은 곳이 시작점보다 남쪽(남쪽으로 가는 길 기준으로 시작점을 지나침)이면
   *               거기서 인도를 따라 북쪽 시작점까지 되돌아오는 거리(m), 아니면 0
   *  지나침이 opts.snapM(12m) 이하면 옆길 가운데선이 강서로에 닿는 자리(옆길 폭의 반)라서
   *  선은 끊은 곳(과 그 앞 20m) 대신 바로 시작점(옆길 모서리)으로 이음 (그림에 갈고리 없음). overshootM 은 그대로 알려 줌
   *  snapped = 그렇게 선을 줄였음 (지나친 거리가 선에 없음 → 거리에 따로 더해야 함)
   * @returns {{line, cut: [lat, lon]|null, overshootM, snapped}}
   */
  function cleanLegInfo(line, start, sidewalk, opts) {
    const o = opts || {};
    const ok = (q) => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1]);
    const pts = (line || []).filter(ok);
    const sw = Number.isFinite(sidewalk) ? sidewalk : (Array.isArray(sidewalk) ? sidewalk.filter(ok) : []);
    const raw = { line: pts, cut: null, overshootM: 0, snapped: false };
    if (pts.length < 2 || !start || (!Number.isFinite(sw) && sw.length < 2)) return raw;
    const lonAt = (lat) => sidewalkLonAt(sw, lat);
    const east = (q) => q[1] - lonAt(q[0]); // 0 이상 = 인도선 위 또는 동쪽(차도 쪽)
    if (east(pts[0]) >= 0) return raw;
    const out = [pts[0]];
    let cut = null;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (east(b) >= 0) { // 인도선에 닿음 → 닿는 점(반 나누기로 찾음)에서 끊음
        let lo = 0, hi = 1;
        for (let k = 0; k < 40; k++) {
          const m = (lo + hi) / 2;
          if (east([a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m]) >= 0) hi = m; else lo = m;
        }
        const lat = a[0] + (b[0] - a[0]) * hi;
        cut = [lat, lonAt(lat)];
        break;
      }
      out.push(b);
    }
    if (!cut) {
      // 안 닿으면 인도선에 가장 가까워진 점에서 끊고 인도선까지 옆으로
      let k = 0;
      for (let i = 1; i < out.length; i++) if (east(out[i]) > east(out[k])) k = i;
      out.length = k + 1;
      cut = [out[k][0], lonAt(out[k][0])];
    }
    out.push(cut);
    // 인도선을 따라 시작점까지: 끊은 곳과 시작점 사이(위도)의 인도선 점들
    const walk = [cut].concat(Number.isFinite(sw) ? [] : sidewalkBetween(sw, cut[0], start[0]), [[start[0], start[1]]]);
    const overshootM = cut[0] < start[0] - 1e-7 ? lineLengthM(walk) : 0;
    const snapped = overshootM > 0 && overshootM <= (o.snapM == null ? 12 : o.snapM);
    if (snapped) {
      // 옆길 가운데선의 끝 20m(교차로 입구)는 버리고 그 앞에서 바로 시작점(모서리)으로
      out.pop();
      while (out.length > 1 && haversineMeters(out[out.length - 1][0], out[out.length - 1][1], cut[0], cut[1]) < 20) out.pop();
      out.push([start[0], start[1]]);
    } else for (const q of walk.slice(1)) out.push(q); // 시작점은 인도선 위
    return { line: removeSpikes(out, o.spikeM || 30), cut, overshootM, snapped };
  }
  /** 인도선 점들 중 위도 fromLat 과 toLat 사이(양 끝 제외)를 from → to 순서로 */
  function sidewalkBetween(sw, fromLat, toLat) {
    const lo = Math.min(fromLat, toLat), hi = Math.max(fromLat, toLat);
    return sw.filter((q) => q[0] > lo + 1e-7 && q[0] < hi - 1e-7)
      .sort((p1, p2) => (fromLat > toLat ? p2[0] - p1[0] : p1[0] - p2[0])).map((q) => [q[0], q[1]]);
  }

  /** 앞뒤로 되돌아가는 짧은 꺾임(양쪽 중 짧은 쪽이 limitM 이하) 과 겹친 점을 지움. 처음·마지막 점은 그대로 */
  function removeSpikes(pts, limitM) {
    let a = pts.slice();
    for (let pass = 0; pass < 20; pass++) {
      let changed = false;
      const next = [a[0]];
      for (let i = 1; i < a.length - 1; i++) {
        const p = next[next.length - 1], b = a[i], c = a[i + 1];
        const d1 = haversineMeters(p[0], p[1], b[0], b[1]), d2 = haversineMeters(b[0], b[1], c[0], c[1]);
        const d13 = haversineMeters(p[0], p[1], c[0], c[1]);
        const dup = d1 < 0.5;
        const backtrack = Math.min(d1, d2) <= limitM && d13 < 0.6 * (d1 + d2) && d13 + 1e-9 < Math.max(d1, d2);
        if (dup || backtrack) { changed = true; continue; }
        next.push(b);
      }
      next.push(a[a.length - 1]);
      a = next;
      if (!changed) break;
    }
    return a;
  }

  /**
   * 골목길을 (다시) 받아야 하는 시작점. 저장은 시작점 이름별: legs["③W"] = { at: [lat, lon], line: [[lat, lon]...] | null, cmp }
   * starts: [{ name: "③W", at: [lat, lon] }]
   * why: "new"(저장 없음·집이 바뀜·예전 좌표 키 저장) / "moved"(시작점 좌표가 바뀜) → 바로 받기,
   *      "nocmp"(지금 비교 방식 전에 받은 것: cmp.cands 없음 = 예전 두 길 형식, 또는 cmp.v 가 LEG_CMP_VERSION 이 아님) → opts.requireCmp 일 때만, 바로 받기
   *      "failed"(받기 실패, 직선 점선) → opts.includeFailed 일 때만 (앱을 열 때 하루 3번까지)
   * @returns {[{name, at, why}]}
   */
  /** 골목길 비교 저장 형식 판: 3 = 후보 전부 + 걷는 시간만 비교 + 5초 규칙 (바뀌면 앱을 열 때 다시 받음) */
  const LEG_CMP_VERSION = 3;
  function legsToFetch(store, home, starts, opts) {
    const failedToo = !!(opts && opts.includeFailed);
    const cmpToo = !!(opts && opts.requireCmp);
    if (!home) return [];
    const same = !!store && !!store.legs && sameHome(store.home, home);
    const seen = new Set(), out = [];
    for (const st of starts || []) {
      if (!st || !st.name || seen.has(st.name)) continue;
      seen.add(st.name);
      const e = same ? store.legs[st.name] : null;
      const ok = e && typeof e === "object" && !Array.isArray(e) && Array.isArray(e.at);
      if (!ok) out.push({ name: st.name, at: st.at, why: "new" });
      else if (!sameStart(e.at, st.at)) out.push({ name: st.name, at: st.at, why: "moved" });
      else if (cmpToo && !(e.cmp && Array.isArray(e.cmp.cands) && e.cmp.v === LEG_CMP_VERSION)) out.push({ name: st.name, at: st.at, why: "nocmp" }); // 지금 비교 방식 전(예전 형식)에 받은 것
      else if (failedToo && !e.line) out.push({ name: st.name, at: st.at, why: "failed" });
    }
    return out;
  }

  /** 앱을 열 때 골목길 자동 다시 받기: 하루(KST 날짜) max(3)번까지. record = { date, count } */
  function legsRetryAllowed(record, today, max) {
    const n = record && record.date === today && Number.isFinite(record.count) ? record.count : 0;
    return n < (max || 3);
  }

  /** 위치에서 선(점들을 이은 선)까지 가장 가까운 거리(m). 선이 없으면 Infinity */
  function distToLineM(pos, line) {
    const pts = (line || []).filter((q) => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1]));
    if (!pos || !pts.length) return Infinity;
    const xy = pts.map((q) => localXY(q[0], q[1], pos.lat, pos.lon)); // 내 위치 = (0, 0)
    if (xy.length === 1) return Math.hypot(xy[0].x, xy[0].y);
    let best = Infinity;
    for (let i = 1; i < xy.length; i++) {
      const a = xy[i - 1], b = xy[i];
      const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / L2)) : 0;
      best = Math.min(best, Math.hypot(a.x + dx * t, a.y + dy * t));
    }
    return best;
  }

  /**
   * 안내를 시작해도 되는지: GPS 가 있고(정확도 accM 이내, staleMs 안) 집과 교회 "사이"에 있을 때만.
   * 사이 = 집에서 homeRadiusM(200m) 안, 또는 어떤 경로든 전체 선(집 → 골목길 → 강서로 경로 → 교회)에서 corridorM(150m) 안
   * lines: 경로마다 전체 선 [[lat, lon], ...]
   * reason: "none"(위치 없음) / "accuracy"(정확도 초과) / "stale"(새 위치 없음) / "outside"(사이 아님) / "ok"
   * @returns {{ok, reason, acc, distM, homeM}}  distM = 가장 가까운 경로 선까지(m)
   */
  function guideStartCheck(pos, nowMs, home, lines, o) {
    const has = !!pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lon);
    const acc = has && Number.isFinite(pos.acc) ? Math.round(pos.acc) : null;
    const distM = has ? Math.min(...(lines || []).map((l) => distToLineM(pos, l)), Infinity) : null;
    const homeM = has && home ? haversineMeters(pos.lat, pos.lon, home.lat, home.lon) : Infinity;
    let reason;
    if (!has) reason = "none";
    else if (!(pos.acc <= o.accM)) reason = "accuracy";
    else if (!(nowMs - pos.t < o.staleMs)) reason = "stale";
    else reason = homeM <= o.homeRadiusM || distM <= o.corridorM ? "ok" : "outside";
    return { ok: reason === "ok", reason, acc, distM: distM === null || !Number.isFinite(distM) ? distM : Math.round(distM), homeM };
  }


  // ───────────────────────── 집 → 시작점 골목길 후보 비교 ─────────────────────────

  /** 선 길이(m) */
  function lineLengthM(line) {
    let d = 0;
    for (let i = 1; i < (line || []).length; i++) d += haversineMeters(line[i - 1][0], line[i - 1][1], line[i][0], line[i][1]);
    return d;
  }
  /** 이름 붙은 점(points[name] = [lat, lon]) 가운데 pos 에서 가장 가까운 점 이름 */
  function nearestNamed(pos, names, points) {
    let best = null, bd = Infinity;
    for (const n of names || []) {
      const q = points && points[n];
      if (!pos || !Array.isArray(q)) continue;
      const d = haversineMeters(pos.lat, pos.lon, q[0], q[1]);
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }
  /** 점 q 를 선에 내린 곳: 선까지 거리(m)·선 처음부터 거리(m) */
  function projectOnLine(line, q) {
    let best = { dist: Infinity, along: 0 }, run = 0;
    for (let i = 1; i < line.length; i++) {
      const a = localXY(line[i - 1][0], line[i - 1][1], q[0], q[1]), b = localXY(line[i][0], line[i][1], q[0], q[1]);
      const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy);
      const t = L ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / (L * L))) : 0;
      const d = Math.hypot(a.x + dx * t, a.y + dy * t);
      if (d < best.dist) best = { dist: d, along: run + L * t };
      run += L;
    }
    return best;
  }
  /** 선이 선분 e0-e1 을 가로지르는 곳의 선 처음부터 거리(m). 끝점에 닿기만 하면 아님. 없으면 null */
  function crossAlong(line, e0, e1) {
    const B = localXY(e1[0], e1[1], e0[0], e0[1]); // e0 = (0, 0)
    let run = 0;
    for (let i = 1; i < line.length; i++) {
      const p = localXY(line[i - 1][0], line[i - 1][1], e0[0], e0[1]), r = localXY(line[i][0], line[i][1], e0[0], e0[1]);
      const dx = r.x - p.x, dy = r.y - p.y, L = Math.hypot(dx, dy);
      const den = dx * B.y - dy * B.x;
      if (den) {
        const t = ((0 - p.x) * B.y - (0 - p.y) * B.x) / den;     // 선 위 위치 0~1
        const u = ((0 - p.x) * dy - (0 - p.y) * dx) / den;       // 횡단보도 위 위치 0~1
        if (t >= 0 && t <= 1 && u > 0.02 && u < 0.98) return run + L * t;
      }
      run += L;
    }
    return null;
  }
  /**
   * 골목길 선이 지나는 횡단보도 (선 처음부터 거리 순)
   *  config 횡단보도(신호표 있음) → "signal": 선이 횡단보도를 가로지르거나, 양 끝을 모두 6m 안으로 지남(옆길을 인도 따라 건넘)
   *  OSM 횡단보도(crossings.json) → 선에서 10m 안. config 횡단보도 가운데에서 25m 안이면 같은 횡단보도라 뺌
   *    신호등 있음 = "nodata"(신호표에 없음: 대기 0 + 표시), 신호등 없음 = "plain"(대기 0)
   * @returns {Array<{kind, key?, alongM, at}>}
   */
  function legCrossings(line, crosswalks, osm) {
    const pts = (line || []).filter((q) => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1]));
    if (pts.length < 2) return [];
    const out = [];
    const cws = Object.entries(crosswalks || {}).filter(([, c]) => c && Array.isArray(c.ends) && c.ends.length === 2);
    for (const [key, c] of cws) {
      let along = crossAlong(pts, c.ends[0], c.ends[1]);
      if (along === null) {
        const p0 = projectOnLine(pts, c.ends[0]), p1 = projectOnLine(pts, c.ends[1]);
        if (p0.dist <= 6 && p1.dist <= 6 && Math.abs(p0.along - p1.along) > 3) along = Math.min(p0.along, p1.along);
      }
      if (along !== null) out.push({ kind: "signal", key, alongM: along, at: [c.lat, c.lon] });
    }
    for (const o of osm || []) {
      const q = [o.lat, o.lon];
      if (cws.some(([, c]) => haversineMeters(o.lat, o.lon, c.lat, c.lon) < 25)) continue;
      const p = projectOnLine(pts, q);
      if (p.dist <= 10) out.push({ kind: o.signal ? "nodata" : "plain", alongM: p.along, at: q });
    }
    return out.sort((a, b) => a.alongM - b.alongM);
  }
  /**
   * 후보 중 고르기: totalSec(걷는 시간) 가장 작은 것. 그것과 closeSec(5초) 이내인 후보가 여럿이면 강서로에 더 북쪽에서 나오는 것
   *  (joinLat = 골목길이 강서로 서쪽 인도에 처음 닿는 위도, 1m 안쪽 차이는 같은 곳 → 시간 적은 쪽. 없으면 names 순서)
   * cands: [{ via, totalSec, joinLat? }], names: 서쪽 인도 점 이름 (북 → 남). @returns via 이름 | null
   */
  function chooseCandidate(cands, names, closeSec) {
    const ok = (cands || []).filter((c) => c && Number.isFinite(c.totalSec));
    if (!ok.length) return null;
    const min = Math.min(...ok.map((c) => c.totalSec));
    const idx = (c) => { const i = (names || []).indexOf(c.via); return i < 0 ? Infinity : i; };
    const north = (c) => (Number.isFinite(c.joinLat) ? c.joinLat : -idx(c) * 1e-3);
    const pool = ok.filter((c) => c.totalSec <= min + (closeSec == null ? 5 : closeSec));
    pool.sort((a, b) => (Math.abs(north(a) - north(b)) > 1e-5 ? north(b) - north(a) : a.totalSec - b.totalSec));
    return pool[0].via;
  }
  /**
   * 집 → 시작점 골목길 후보 전부 (시작점 하나):
   *  (가) via = 시작점: 집 → 시작점 OSRM 선
   *  (나) via = 시작점보다 북쪽(names 순서상 앞)의 서쪽 인도 점 하나하나: 집 → 그 점 OSRM 선 → 서쪽 인도를 따라 남쪽 시작점까지
   *  OSRM 선은 cleanLeg 로 정리. 강서로 인도에 닿는 곳이 시작점보다 남쪽이면(지나침) 되돌아오는 거리(overshootM)도 후보 거리에 들어감:
   *   - 지나침이 12m 넘으면 cleanLegInfo 가 그 되돌아오는 인도 구간을 선에 넣음 → 선 길이에 이미 있음 (또 더하지 않음)
   *   - 12m 이하로 선을 줄였으면(snapped, (가)만) 선에 없음 → 그만큼 거리·시간에 더함
   *  비교는 걷는 시간만 (신호 대기는 빼고): totalSec = walkSec = 거리 ÷ 평소 속도
   * o = { start: {name, at}, names, points, sidewalk, raw(name) → OSRM 선|null, stats(line) → {distM, walkSec, ...}|null, speedMps, closeSec }
   * @returns {{ cands: [{via, distM, walkSec, totalSec, overshootM, addedM, joinLat, ...}|{via, failed: true}], lines: {via: line}, chosen }}
   */
  function legCandidates(o) {
    const st = o.start, names = o.names || [], sw = o.sidewalk;
    const k = names.indexOf(st.name);
    const vias = (k < 0 ? [] : names.slice(0, k)).concat([st.name]);
    const cands = [], lines = {};
    for (const via of vias) {
      const raw = o.raw(via);
      if (!raw) { cands.push({ via, failed: true }); continue; }
      const at = via === st.name ? st.at : o.points[via];
      const info = cleanLegInfo(raw, at, sw, o.cleanOpts);
      let line = info.line;
      if (via !== st.name) line = line.concat(Array.isArray(sw) ? sidewalkBetween(sw, at[0], st.at[0]) : [], [[st.at[0], st.at[1]]]);
      // 지나침: 시작점 기준 (인도에 닿은 곳 → 북쪽 시작점까지)
      const cut = info.cut;
      const overshootM = cut && cut[0] < st.at[0] - 1e-7
        ? Math.round(lineLengthM([cut].concat(Array.isArray(sw) ? sidewalkBetween(sw, cut[0], st.at[0]) : [], [st.at]))) : 0;
      // 선에 없는 지나침만 더함: (가)에서 12m 이하로 선을 줄인 경우 (그때 info.overshootM = 시작점 기준 지나침)
      const addedM = via === st.name && info.snapped ? Math.round(info.overshootM) : 0;
      let r = null;
      try { r = o.stats ? o.stats(line) : null; } catch { r = null; }
      const sp = o.speedMps || 1.25;
      const lineM = r && Number.isFinite(r.distM) ? r.distM : lineLengthM(line);
      const distM = Math.round(lineM + addedM), walkSec = Math.round((lineM + addedM) / sp);
      const c = Object.assign({}, r, { via, overshootM, addedM, joinLat: cut ? Math.round(cut[0] * 1e6) / 1e6 : null,
        distM, walkSec, totalSec: walkSec });
      for (const k of ["items", "waitSec", "worstUsed"]) delete c[k]; // 신호 대기는 비교에 안 씀
      cands.push(c);
      lines[via] = line;
    }
    return { cands, lines, chosen: chooseCandidate(cands, names, o.closeSec) };
  }
  /**
   * config 첫 구간 거리("출발 → ③ 다이소 앞" 605m 등)와 골목길 기준 거리 비교 (바꾸지 않고 알려 주기만)
   *  골목길 기준 = 골목길 + 경로 선에서 시작점 → 첫 횡단보도 끝까지
   *  big = 차이가 60m 또는 15% 넘음
   */
  function configLegDiff(route, legM, crosswalks) {
    const segs = route.segments || [];
    const w = segs.find((s) => s.type === "walk");
    const cs = segs.find((s) => s.type === "crosswalk");
    const cfgM = w ? Number(w.distance_m != null ? w.distance_m : w.distance) : NaN;
    if (!Number.isFinite(cfgM) || !Number.isFinite(legM)) return null;
    const c = cs && crosswalks[cs.key || cs.ref];
    const path = route.path || [];
    let along = 0;
    if (c && c.ends && path.length) {
      let k = path.findIndex((q) => c.ends.some((e) => haversineMeters(q[0], q[1], e[0], e[1]) < 1));
      if (k > 0) along = lineLengthM(path.slice(0, k + 1));
    }
    const mineM = Math.round(legM + along);
    const diffM = mineM - Math.round(cfgM);
    return { cfgM: Math.round(cfgM), mineM, diffM, big: Math.abs(diffM) > Math.max(60, cfgM * 0.15) };
  }

  /**
   * 선이 왔던 길을 되돌아간 길이(m): 선을 2m 간격으로 잘게 나눈 뒤,
   * 선을 따라 간 거리가 긴데(길이 L) 두 점이 서로 nearM(8m) 안이면 "갔다가 돌아옴" → 되돌아간 길이 ≈ (L − 두 점 거리) / 2. 가장 큰 값.
   * (지도에 그린 선이 횡단보도를 지나쳤다가 되돌아오는지 검사용)
   */
  function backtrackM(line, nearM) {
    const near = nearM || 8;
    const pts = [];
    const along = [];
    let acc = 0;
    for (let i = 0; i < (line || []).length; i++) {
      const q = line[i];
      if (i === 0) { pts.push(q); along.push(0); continue; }
      const p = line[i - 1];
      const d = haversineMeters(p[0], p[1], q[0], q[1]);
      const n = Math.max(1, Math.ceil(d / 2));
      for (let k = 1; k <= n; k++) {
        pts.push([p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n]);
        along.push(acc + d * k / n);
      }
      acc += d;
    }
    let worst = 0;
    for (let i = 0; i < pts.length; i++) {
      for (let k = pts.length - 1; k > i; k--) {
        const L = along[k] - along[i];
        if (L / 2 <= worst) break;
        if (L <= 2 * near) break;
        const d = haversineMeters(pts[i][0], pts[i][1], pts[k][0], pts[k][1]);
        if (d < near && (L - d) / 2 > worst) { worst = (L - d) / 2; break; }
      }
    }
    return Math.round(worst);
  }

  /** 교회(도착지)에서 radiusM(30m) 안에 들어왔는지 */
  function isArrived(pos, dest, radiusM) {
    if (!pos || !dest) return false;
    return haversineMeters(pos.lat, pos.lon, dest.lat, dest.lon) <= (radiusM || 30);
  }

  Object.assign(C, {
    cleanHome, dashOrigin, cleanLeg, sidewalkLonAt, sameStart, sameHome, osrmFootUrl, parseOsrmLine, legsToFetch, legsRetryAllowed, isArrived,
    distToLineM, guideStartCheck, lineLengthM, backtrackM, nearestNamed, projectOnLine, legCrossings, chooseCandidate, legCandidates, cleanLegInfo, configLegDiff, LEG_CMP_VERSION,
    haversineMeters, gpsNearRoute, pathFromPosition, updateCrossingTrack,
    pruneSamples, isStationary, rectsOverlap, placeBubbles,
  });
})(typeof window !== "undefined" ? window : globalThis);
