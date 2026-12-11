/*
 * 이 파일이 하는 일: 지도 (카카오맵. 카카오맵이 3초 안에 안 뜨면 Leaflet + OpenStreetMap 타일로 자동 대체)
 *  - 카카오맵은 kakao-map.js 가 Leaflet 과 같은 모양(GreenWalkKakaoL)으로 감싸 줌 → 아래 코드는 두 지도에서 같이 돌아감
 *  - 경로 선(선택한 경로 = 파랑 + 흰 테두리 + 화살표, 나머지 = 회청색), 말풍선, 횡단보도 신호 알약, 도착 핀, 현재 위치
 *  - 집 아이콘 + 집 → 각 경로 첫 지점: 걸은 길 기록 > 저장된 골목길(OSRM) 실선 > 직선 점선 (안내 모드에서는 안 그림)
 *    (집 위치·기록은 localStorage 에서 읽어 지도에 그리기만 함, 어디로도 보내지 않음)
 *  - 지도 맞추기. 아이콘은 모두 인라인 SVG (이모티콘 쓰지 않음). ui.js 가 만든 window.GreenWalkApp 을 씀
 */
(function () {
  "use strict";

  const A = window.GreenWalkApp;
  const { C, CFG, S, $, esc, ROUTES, CW_KEYS } = A;
  // 지도 엔진: initMap 이 카카오(GreenWalkKakaoL) 또는 Leaflet(window.L) 으로 정함
  let L = window.L;

  const BLUE = "#1E6FFF";
  const ICON_WALKER = `<svg class="walker" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="${BLUE}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13" cy="4" r="2" fill="${BLUE}" stroke="none"/><path d="M12.5 8l-2 6 3 2.5 1 5M10.5 14l-1.5 3.5-2.5 3M12.5 8l2.5 3h3M12.5 8L9 10l-1.5 3"/></svg>`;
  const ICON_PIN = `<svg viewBox="0 0 46 56" width="38" height="46" aria-hidden="true"><path d="M23 2C11.4 2 2 11.2 2 22.6 2 37 23 54 23 54S44 37 44 22.6C44 11.2 34.6 2 23 2z" fill="#F04452" stroke="#fff" stroke-width="2"/><text x="23" y="27" text-anchor="middle" font-size="12" font-weight="700" fill="#fff" font-family="Pretendard, sans-serif">도착</text></svg>`;
  const ICON_HOME = `<svg viewBox="0 0 34 34" width="34" height="34" aria-hidden="true"><circle cx="17" cy="17" r="15" fill="#fff" stroke="#4E5968" stroke-width="2"/><path d="M9.5 16.5L17 10l7.5 6.5M12 14.5V24h10v-9.5M15 24v-5h4v5" fill="none" stroke="#4E5968" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const PIN_SIZE = [38, 46], PIN_ANCHOR = [19, 45]; // 도착 핀 (신호 알약을 덜 가리게 작게)
  const arrowSvg = (deg) => `<svg viewBox="0 0 12 12" width="12" height="12" style="transform:rotate(${deg}deg)" aria-hidden="true"><path d="M3.5 2.5L8 6l-4.5 3.5" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  /** 카카오맵을 먼저 시도 → 키·도메인 오류거나 3초 안에 안 뜨면 Leaflet. 끝나면 지도 만들기 */
  async function initMap() {
    let kakao = false;
    try {
      kakao = !!window.loadKakaoMaps && !!window.GreenWalkKakaoL &&
        await window.loadKakaoMaps(CFG.KAKAO_JS_KEY, CFG.KAKAO_TIMEOUT_MS || 3000);
    } catch (e) {
      kakao = false;
    }
    L = kakao ? window.GreenWalkKakaoL : window.L;
    A.L = L;
    S.mapEngine = kakao ? "kakao" : "leaflet";
    if (!L) {
      S.mapEngine = "none";
      $("map").innerHTML = '<p class="notice" style="margin:70px 12px">지도를 불러오지 못했어요.</p>';
      return;
    }
    $("map").classList.add("engine-" + S.mapEngine);
    buildMap();
  }

  function buildMap() {
    const kakao = S.mapEngine === "kakao";
    const c0 = CFG.crosswalks[CW_KEYS[0]];
    const map = L.map("map", { zoomControl: false, attributionControl: true })
      .setView([c0.lat, c0.lon], 17); // 처음 보기 (선택한 경로 전체로 맞춤)
    if (!kakao) addLeafletTiles(map);
    S.map = map;
    buildLayers(map);
  }

  /** Leaflet 대체 지도의 타일 */
  function addLeafletTiles(map) {
    // 지도 타일: CARTO Voyager (밝고 단순). 2026-09-25 부터 CARTO 래스터 타일은 API 키가 있어야 나옴 →
    // config.js 의 CARTO_BASEMAP_KEY 가 비어 있으면 OpenStreetMap 기본 타일을 씀 (키 없이 워터마크 타일이 뜨는 것 방지)
    const cartoKey = String(CFG.CARTO_BASEMAP_KEY || "").trim();
    const tiles = cartoKey
      ? L.tileLayer("https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=" + encodeURIComponent(cartoKey), {
        subdomains: "abcd", maxZoom: 20,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
      })
      : L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      });
    tiles.addTo(map);
  }

  function buildLayers(map) {
    const c0 = CFG.crosswalks[CW_KEYS[0]];
    map.createPane("routesDim").style.zIndex = 410;   // 선택 안 된 경로
    map.createPane("routesSel").style.zIndex = 420;   // 선택한 경로 (맨 위)
    map.createPane("routeArrows").style.zIndex = 430; // 진행 방향 화살표
    map.getPane("routeArrows").style.pointerEvents = "none";

    // 경로 선: 선택 안 됨 = 회청색 굵기 5 / 선택 = 흰 테두리 + 파랑 굵기 8 + 흰 화살표. 누르면 그 경로 선택
    const line = (pane, color, weight, extra) => L.polyline([], Object.assign(
      { pane, color, weight, opacity: 1, interactive: false, lineCap: "round", lineJoin: "round" }, extra));
    for (const r of ROUTES) {
      const pick = (e) => { if (e) L.DomEvent.stopPropagation(e); A.selectRoute(r.id, true); };
      // 누르는 영역 (지도까지 전달하지 않음 → 경로 선을 누르면 "빈 곳 누름"이 아님)
      const hit = L.polyline([], { pane: "routesDim", color: "#000", weight: 22, opacity: 0, interactive: true,
        bubblingMouseEvents: false }).addTo(map);
      const dim = line("routesDim", "#A8B5C8", 5).addTo(map);
      const outline = line("routesSel", "#fff", 12);
      const main = line("routesSel", BLUE, 8);
      // 집(또는 1.5km 안의 GPS) → 첫 지점: 파란 동그란 점선 (모든 경로)
      const dash = line("routesSel", BLUE, 6, { dashArray: "0.1 11" });
      // 집 → 첫 지점 골목길 (집 저장 때 받아 둔 OSRM 도보 경로) 실선
      const leg = line("routesDim", "#A8B5C8", 4);
      hit.on("click", pick);
      const bubble = L.marker(r.bubble ? r.bubble.at : [c0.lat, c0.lon], { keyboard: false, zIndexOffset: 500 }).on("click", pick);
      S.lines[r.id] = { hit, dim, outline, main, dash, leg, bubble, key: "", sel: false, shown: false };
    }
    S.arrows = L.layerGroup().addTo(map);
    // 횡단보도: 양 끝을 잇는 짧은 줄무늬 + 신호 알약
    for (const key of CW_KEYS) {
      const cw = CFG.crosswalks[key];
      if (cw.ends) {
        L.polyline(cw.ends, { color: "#fff", weight: 7, opacity: 1, interactive: false }).addTo(map);
        L.polyline(cw.ends, { color: "#8A8F98", weight: 7, opacity: 0.9, dashArray: "2 3", interactive: false }).addTo(map);
      }
      // 알약을 누른 건 "빈 곳 누름"이 아님 (click 을 받아 지도로 넘기지 않음)
      S.markers[key] = { marker: L.marker([cw.lat, cw.lon], { keyboard: false, zIndexOffset: 1000 }).on("click", () => {}).addTo(map),
        html: "", w: 0, h: 0, anchor: [0, 0] };
    }
    // 도착(교회): 빨간 물방울 핀 + 흰 글씨 "도착"
    const ch = CFG.church;
    L.marker([ch.lat, ch.lon], {
      icon: L.divIcon({ className: "pin-icon", html: ICON_PIN, iconSize: PIN_SIZE, iconAnchor: PIN_ANCHOR }),
      title: ch.label, zIndexOffset: 1200, keyboard: false,
    }).on("click", () => {}).addTo(map);
    // 집 아이콘·걸은 길 (drawHome 이 채움)
    S.homeLayer = L.layerGroup().addTo(map);
    map.on("zoomend", () => { layoutBubbles(); drawArrows(); setTimeout(placeCredit, 60); });
    // 지도 빈 곳을 짧게 한 번 누름 (끌기·두 손가락 확대 뒤에는 click 이 오지 않음, 선·말풍선·알약은 지도까지 안 옴)
    //  두 번 빠르게 누르기(확대)는 숨기기로 치지 않음 → 0.25초 기다렸다가 판단
    let tapTimer = null;
    //  카카오맵은 선·알약을 눌러도 지도 click 이 같이 올 수 있음 → 방금(0.5초 안) 지도 위 요소를 눌렀으면 무시
    map.on("click", () => {
      clearTimeout(tapTimer);
      tapTimer = setTimeout(() => {
        if (Date.now() - (A.layerTapAt || 0) < 500) return;
        if (A.onMapTap) A.onMapTap();
      }, 250);
    });
    map.on("dblclick zoomstart movestart", () => clearTimeout(tapTimer));
  }

  /** 현재 위치 파란 점 (첫 위치가 잡힐 때 만듦) */
  function drawMe(lat, lon, acc) {
    if (!S.map) return;
    if (!S.me) {
      S.meAcc = L.circle([lat, lon], { radius: acc, color: BLUE, weight: 1, fillColor: BLUE, fillOpacity: 0.08, interactive: false }).addTo(S.map);
      S.me = L.circleMarker([lat, lon], { radius: 8, color: "#fff", weight: 3, fillColor: BLUE, fillOpacity: 1 }).addTo(S.map);
      return;
    }
    S.me.setLatLng([lat, lon]);
    S.meAcc.setLatLng([lat, lon]).setRadius(acc);
  }

  /** 지도를 경로 하나가 다 보이게 맞춤 (아래 카드·위 안내에 가리지 않게 여백) */
  function fitRoute(id) {
    if (!S.map) return;
    const r = ROUTES.find((x) => x.id === id);
    if (!r || !r.path) return;
    // 출발하기 뒤 / 안내 중 집 출발 기준: 집 → 시작점(골목길·기록, 없으면 집)까지 포함해 집 → 교회 전체가 보이게
    const homeMode = S.mode !== "guide" || guideHomeBased(r.id);
    const home = A.loadHome();
    const pre = homeMode ? homePrefix(r) || (S.mode === "guide" && home ? [[home.lat, home.lon]] : []) : [];
    const pts = pre.concat(r.path);
    const p = A.calcPos();
    if (p && A.nearRoute(r.path, p)) pts.push([p.lat, p.lon]);
    const sheet = S.mode === "guide" ? $("guide-bottom") : $("sheet");
    const bottom = sheet && !sheet.hidden ? sheet.offsetHeight : 90;
    // 안내 모드: 위쪽 안내 패널이 가리는 만큼(패널 아래 끝 + 여유) 위 여백
    const gp = $("guide-panel");
    const top = S.mode === "guide" ? Math.round((gp && !gp.hidden ? gp.getBoundingClientRect().bottom : 160) + 24) : 60;
    S.map.fitBounds(pts, { paddingTopLeft: [40, top], paddingBottomRight: [70, bottom + 30], maxZoom: 18 });
  }

  /** 알약·말풍선 글자 폭 재기 (겹침 계산용) */
  let measureCtx = null;
  function textWidth(text, weight, px) {
    if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
    const fam = getComputedStyle(document.body).fontFamily || "sans-serif";
    measureCtx.font = `${weight} ${px}px ${fam}`;
    return Math.ceil(measureCtx.measureText(text).width);
  }

  /** 신호 알약을 횡단보도 점의 어느 쪽에 붙일지 (n/s/e/w) */
  function pillAnchor(side, w, h) {
    const g = 6;
    switch (side) {
      case "n": return [w / 2, h + g];
      case "s": return [w / 2, -g];
      case "w": return [w + g, h / 2];
      default: return [-g, h / 2]; // "e"
    }
  }

  /**
   * 말풍선 자리 잡기: 선택한 경로 → 추천 → 나머지 순서로, 서로·신호 알약과 겹치지 않는 쪽을 고름 (geo.js placeBubbles)
   * 꼬리(삼각형)는 고른 쪽에 맞춰 선을 가리킴. 확대/축소하면 다시 계산
   */
  function layoutBubbles() {
    if (!S.map) return;
    // 피할 것: 도착 핀, 집 아이콘, 신호 알약
    const ch = S.map.latLngToContainerPoint([CFG.church.lat, CFG.church.lon]);
    const obstacles = [{ left: ch.x - PIN_ANCHOR[0], top: ch.y - PIN_ANCHOR[1], w: PIN_SIZE[0], h: PIN_SIZE[1] }];
    const home = A.loadHome();
    if (home) {
      const hpx = S.map.latLngToContainerPoint([home.lat, home.lon]);
      obstacles.push({ left: hpx.x - 17, top: hpx.y - 17, w: 34, h: 34 });
    }
    for (const key of Object.keys(S.markers)) {
      const m = S.markers[key];
      if (!m.w) continue;
      const cw = CFG.crosswalks[key];
      const p = S.map.latLngToContainerPoint([cw.lat, cw.lon]);
      obstacles.push({ left: p.x - m.anchor[0], top: p.y - m.anchor[1], w: m.w, h: m.h });
    }
    const items = [];
    for (const r of ROUTES) {
      const L1 = S.lines[r.id];
      if (!L1.shown) continue;
      const p = S.map.latLngToContainerPoint(r.bubble.at);
      const w = Math.max(textWidth(L1.tTop, 600, L1.sel ? 12 : 11), textWidth(L1.tMain, 800, L1.sel ? 17 : 14)) + 18;
      items.push({ id: r.id, x: p.x, y: p.y, w, h: L1.sel ? 46 : 38, side: r.bubble.side, rank: L1.sel ? 0 : L1.best ? 1 : 2 });
    }
    items.sort((a, b) => a.rank - b.rank);
    const pos = C.placeBubbles(items, obstacles);
    for (const it of items) {
      const L1 = S.lines[it.id];
      const q = pos[it.id];
      const anchor = [Math.round(it.x - q.left), Math.round(it.y - q.top)];
      const html = `<div class="bub t-${q.side}${L1.sel ? " sel" : ""}"><small>${esc(L1.tTop)}</small><b>${esc(L1.tMain)}</b></div>`;
      const key = html + "|" + anchor.join(",") + "|" + it.w;
      if (L1.key === key) continue;
      L1.key = key;
      L1.bubble.setIcon(L.divIcon({ className: "bubble-icon", html, iconSize: [it.w, it.h], iconAnchor: anchor }));
      L1.bubble.setZIndexOffset(L1.sel ? 900 : 500);
    }
  }

  /** 선택한 경로 위에 진행 방향 작은 흰 화살표 (화면에서 약 70px 간격) */
  function drawArrows() {
    if (!S.map || !S.arrows) return;
    const pts = S.arrowPath || [];
    const key = S.map.getZoom() + "|" + JSON.stringify(pts);
    if (key === S.arrowKey) return;
    S.arrowKey = key;
    S.arrows.clearLayers();
    if (pts.length < 2) return;
    const px = pts.map((p) => S.map.project(p, S.map.getZoom()));
    const gap = 70;
    let carry = gap / 2;
    for (let i = 0; i < px.length - 1; i++) {
      const a = px[i], b = px[i + 1];
      const len = a.distanceTo(b);
      const deg = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
      let d = carry;
      while (d < len) {
        const t = d / len;
        const ll = S.map.unproject(L.point(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t), S.map.getZoom());
        L.marker(ll, { pane: "routeArrows", interactive: false, keyboard: false,
          icon: L.divIcon({ className: "arrow-icon", html: arrowSvg(Math.round(deg)), iconSize: [12, 12], iconAnchor: [6, 6] }) })
          .addTo(S.arrows);
        d += gap;
      }
      carry = d - len;
    }
  }

  /** 횡단보도 하나의 지금 신호: 색, 남은 초, 출처(live / chain / table, 정보 없음이면 noinfo) */
  function signalNow(cw, nowSod, M) {
    const model = S.table ? M.modelFor(cw.crosswalk_id, cw.direction) : null;
    // 남은 시간 "모름"으로 상태만 받았고 신호표와 다름 → 받은 색 + "?"
    if (model && model.stateCheck === "mismatch") return { tone: model.obsState, sec: null, unknown: true };
    const st = model ? model.stateAt(nowSod) : null;
    if (!st || st.source === "none") return { tone: "gray", sec: null, noinfo: true };
    const sec = st.isGreen ? st.remaining : st.nextGreenStart - nowSod;
    return { tone: st.isGreen ? "green" : "red", sec: Math.max(0, Math.ceil(sec - 1e-6)), source: st.source,
      estimated: model.stateCheck === "match" };   // 상태는 실시간과 맞고 숫자는 신호표 → 작게 "예상"
  }
  /** 알약 안 글자: "23초" / 정보 없음 "–" / 시간 모름 "?" */
  const pillText = (s) => (s.noinfo ? "–" : s.unknown ? "?" : `${s.sec}초`);
  /** 신호 알약 (색 점 + 남은 초, 상태만 맞춘 신호표 값이면 작게 "예상") — 지도 위 작은 것, 안내 카드의 큰 것 같이 씀 */
  const pillHtml = (s, cls, tag) =>
    `<${tag} class="${cls}"><i class="dot ${s.tone}"></i>${pillText(s)}${s.estimated ? '<small class="est">예상</small>' : ""}</${tag}>`;

  /** 도착 핀이 화면에서 차지하는 네모 */
  function pinRect() {
    const p = S.map.latLngToContainerPoint([CFG.church.lat, CFG.church.lon]);
    return { left: p.x - PIN_ANCHOR[0], top: p.y - PIN_ANCHOR[1], w: PIN_SIZE[0], h: PIN_SIZE[1] };
  }
  /** 신호 알약을 붙일 쪽: config 의 labelSide 부터, 도착 핀과 겹치면 다른 쪽 (다 겹치면 labelSide) */
  function pillSide(cw, w, h) {
    if (!S.map) return cw.labelSide;
    const pin = pinRect();
    const p = S.map.latLngToContainerPoint([cw.lat, cw.lon]);
    const sides = [cw.labelSide || "e"].concat(["n", "s", "e", "w"].filter((x) => x !== cw.labelSide));
    for (const side of sides) {
      const a = pillAnchor(side, w, h);
      if (!C.rectsOverlap({ left: p.x - a[0], top: p.y - a[1], w, h }, pin, 2)) return side;
    }
    return cw.labelSide;
  }

  /** 횡단보도 신호 알약 갱신. 선택한 경로(routeKeys)의 횡단보도만 크게, 나머지는 작고 반투명. 출처별 개수를 돌려줌 */
  function updateMarkers(nowSod, M, routeKeys) {
    const counts = { live: 0, chain: 0 };
    for (const key of CW_KEYS) {
      const cw = CFG.crosswalks[key];
      const s = signalNow(cw, nowSod, M);
      if (s.source === "live") counts.live++;
      if (s.source === "chain") counts.chain++;
      const m = S.markers[key];
      if (!S.map || !m) continue;
      const sel = routeKeys.has(key);
      const html = pillHtml(s, sel ? "pill sel" : "pill", "div");
      const h = sel ? 26 : 20;
      const w = textWidth(pillText(s), 700, sel ? 15 : 12) + (sel ? 10 + 5 + 17 : 8 + 5 + 13) + 2 +
        (s.estimated ? textWidth("예상", 600, 10) + 3 : 0);
      const side = pillSide(cw, w, h);
      if (m.html !== html || m.side !== side) {
        m.html = html;
        m.side = side;
        m.w = w; m.h = h; m.anchor = pillAnchor(side, w, h);
        m.marker.setIcon(L.divIcon({ className: "sig-icon", html, iconSize: [w, h], iconAnchor: m.anchor }));
        m.marker.setZIndexOffset(sel ? 1100 : 1000);
      }
    }
    return counts;
  }

  /** 집 아이콘 + 걸은 길 기록(집 → 선택한 경로 첫 지점까지) 실선. 바뀔 때만 다시 그림 */
  function drawHome(selId) {
    if (!S.map || !S.homeLayer) return;
    const home = A.loadHome();
    const rec = A.loadRecord();
    const r = ROUTES.find((x) => x.id === selId);
    const guide = S.mode === "guide";
    const key = JSON.stringify([home, rec.length, rec.length ? rec[rec.length - 1][2] : 0, selId, guide]);
    if (key === S.homeKey) return;
    S.homeKey = key;
    S.homeLayer.clearLayers();
    // 집 아이콘만 (집 → 시작점 선은 drawRoutes 가 경로 선과 함께 그림)
    if (home) {
      L.marker([home.lat, home.lon], { keyboard: false, interactive: false, zIndexOffset: 800,
        icon: L.divIcon({ className: "home-icon", html: ICON_HOME, iconSize: [34, 34], iconAnchor: [17, 17] }) })
        .addTo(S.homeLayer);
    }
  }

  /**
   * 집 → 이 경로 첫 지점 선 (안내 모드에서는 없음):
   *  걸은 길 기록(집 → 강서로 부분)이 있으면 그것이 우선 → 집에 있으면 저장된 골목길(OSRM) → 없으면 null(직선 점선)
   *  byRecord 는 선택한 경로에만 씀 (기록은 한 줄이라)
   */
  function homePrefix(r, opts) {
    const o = opts || {};
    if (!r || !r.path || !r.path.length) return null;
    // 안내 모드에서는 선택한 경로가 집 출발 기준(멀리 있거나 GPS 없음)일 때만 (내 위치 기준이면 집 연결선 없음)
    if (S.mode === "guide" && !guideHomeBased(r.id)) return null;
    if (o.sel !== false) {
      const rec = A.loadRecord();
      if (rec.length >= 2) {
        const pts = C.recordToRoute(rec, r.path[0], 30);
        if (pts.length >= 2) return pts;
      }
    }
    const pos = A.calcPos();
    const origin = C.dashOrigin(A.loadHome(), pos, r.path, CFG.GPS_MAX_FROM_START_M);
    const leg = origin && origin.from === "home" ? A.homeLeg(r.path[0]) : null;
    if (leg) leg.osrm = true; // 출처 표기 "경로: OSRM / FOSSGIS" 는 골목길 선을 그릴 때만
    return leg;
  }

  /** 안내 모드에서 이 경로가 선택돼 있고 집 출발 기준으로 계산 중인지 */
  function guideHomeBased(id) {
    const sel = S.lastSel;
    return S.mode === "guide" && !!sel && sel.route.id === id && !!sel.homeBased;
  }

  /** "경로: OSRM / FOSSGIS" 출처: 골목길 선을 그릴 때만. 카카오 = 왼쪽 아래 로고 옆 회색 글자, Leaflet = 출처 표기 줄 안 */
  const OSRM_CREDIT = '<span class="osrm-credit">경로: OSRM / FOSSGIS</span>';
  function setCredit(on) {
    const el = $("map-credit");
    if (S.mapEngine === "leaflet") {
      if (el) el.hidden = true;
      if (S.creditOn !== on) {
        if (on) S.map.attributionControl.addAttribution(OSRM_CREDIT);
        else S.map.attributionControl.removeAttribution(OSRM_CREDIT);
      }
    } else if (el) {
      el.hidden = !on;
      if (on) placeCredit();
    }
    S.creditOn = on;
  }
  /** 카카오 로고(축척 막대 옆, 확대 단계마다 자리가 바뀜) 바로 오른쪽에 붙임 */
  function placeCredit() {
    const el = $("map-credit");
    if (!el || el.hidden || S.mapEngine !== "kakao") return;
    const logo = $("map").querySelector('img[src*="m_bi"]');
    const mr = $("map").getBoundingClientRect();
    const r = logo ? logo.getBoundingClientRect() : null;
    el.style.left = (r && r.width ? Math.round(r.right - mr.left + 5) : 144) + "px";
    el.style.bottom = (r && r.width ? Math.round(mr.bottom - r.bottom) : 8) + "px";
  }

  /** 경로 선·말풍선 그리기: 선택한 경로만 강조, 안내 모드에서는 선택한 경로만 */
  function drawRoutes(results, bestId, selId) {
    if (!S.map) return;
    const pos = A.calcPos();
    const home = A.loadHome();
    drawHome(selId);
    S.arrowPath = [];
    let osrm = false;
    for (const r of ROUTES) {
      const L1 = S.lines[r.id];
      const res = results.find((x) => x.route.id === r.id);
      const usable = res && !res.invalid && (S.mode !== "guide" || r.id === selId);
      const sel = usable && r.id === selId;
      // 선택한 경로: GPS 가 경로 위(30m 안)면 지금 위치부터 실선
      const near = pos && A.nearRoute(r.path, pos);
      const geo = usable ? C.pathFromPosition(r.path, sel && near ? pos : null) : { solid: [], dashed: null };
      L1.hit.setLatLngs(usable ? r.path : []);
      L1.dim.setLatLngs(usable && !sel ? r.path : []);
      // 집 → 이 경로 첫 지점 (안내 모드에서는 안 그림, GPS 가 이미 경로 위여도 안 그림)
      //  선택한 경로에 걸은 길 기록이 있으면 기록이 우선 → 집에 있으면 저장된 골목길 실선 → 없으면 직선 점선
      //  (GPS 가 집 밖 1.5km 안이면 GPS → 첫 지점 직선 점선)
      //  선택한 경로: 그 선을 경로 선 앞에 붙여 집 → 교회 전부 파란 실선(흰 테두리) + 화살표
      //  선택 안 된 경로: 골목길만 연한 회색 (기록은 선택한 경로에만)
      const onPath = sel && geo.dashed === null && near;
      // 안내 모드에서는 선택한 경로가 집 출발 기준일 때만 집 연결선 (경로 카드 화면과 같은 규칙)
      const homeMode = S.mode !== "guide" || (sel && !!res.homeBased);
      const o = usable && homeMode && !onPath
        ? C.dashOrigin(home, pos, r.path, CFG.GPS_MAX_FROM_START_M) : null;
      const prefix = usable && !onPath ? homePrefix(r, { sel }) : null;
      if (prefix && prefix.osrm) osrm = true;
      L1.leg.setLatLngs(!sel && prefix ? prefix : []).addTo(S.map);
      // 안내 모드 + 내 위치 기준인데 아직 경로 위가 아님: 내 위치 → 경로 첫 지점 점선 (집 연결선은 아님)
      const meDash = sel && S.mode === "guide" && !homeMode && near && geo.dashed ? geo.dashed : null;
      L1.dash.setLatLngs(o && !prefix ? [[o.lat, o.lon], r.path[0]] : meDash || []).addTo(S.map);
      if (sel) {
        const full = prefix ? prefix.concat(geo.solid) : geo.solid;
        L1.outline.setLatLngs(full).addTo(S.map);
        L1.main.setLatLngs(full).addTo(S.map);
        L1.prefixLen = prefix ? prefix.length : 0;
        S.arrowPath = full;
      } else {
        L1.outline.remove(); L1.main.remove();
      }
      // 말풍선: 위 줄 "추천"/"경로 D", 아래 줄 "17분" — 선택된 것만 파란 배경, 나머지는 작게
      if (!usable || !res.ok || !r.bubble) { L1.bubble.remove(); L1.shown = false; L1.key = ""; continue; }
      const sm = C.routeSummary(res, r.id === bestId);
      L1.tTop = sm.title;
      L1.tMain = sm.minutesText;
      L1.sel = sel;
      L1.best = r.id === bestId;
      L1.shown = true;
      if (!S.map.hasLayer(L1.bubble)) L1.bubble.addTo(S.map);
    }
    setCredit(osrm);
    layoutBubbles();
    drawArrows();
  }

  Object.assign(A, { ICON_WALKER, ICON_HOME, homePrefix, initMap, drawMe, fitRoute, signalNow, pillHtml, updateMarkers, drawRoutes });
})();
