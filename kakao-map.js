/*
 * 이 파일이 하는 일: 카카오맵 불러오기 + 카카오맵을 map.js 가 쓰는 Leaflet 모양(일부)으로 감싸기
 *  - loadKakaoMaps(key, timeoutMs): SDK 를 불러오고, 작은 숨은 지도로 타일이 실제로 오는지까지 확인 (키·도메인 오류 걸러냄)
 *    → 3초 안에 안 되면 false → map.js 가 지금의 Leaflet(OpenStreetMap) 지도를 대신 씀
 *  - window.GreenWalkKakaoL: map / polyline / marker(+divIcon → CustomOverlay) / layerGroup / circle / circleMarker / point
 *    좌표 순서 주의: 카카오는 new kakao.maps.LatLng(lat, lng). 여기서는 Leaflet 처럼 [lat, lon] 을 받음
 *  - 확대 단계: Leaflet zoom ≈ 20 − 카카오 level (zoom 18 = level 2)
 */
(function () {
  "use strict";

  const K = () => window.kakao.maps;
  /** [lat, lon] 또는 {lat, lng|lon} → [lat, lon] */
  function norm(ll) {
    if (Array.isArray(ll)) return [Number(ll[0]), Number(ll[1])];
    if (ll && typeof ll.getLat === "function") return [ll.getLat(), ll.getLng()];
    return [Number(ll.lat), Number(ll.lng !== undefined ? ll.lng : ll.lon)];
  }
  const toLL = (ll) => { const a = norm(ll); return new (K().LatLng)(a[0], a[1]); };
  const fromLL = (k) => ({ lat: k.getLat(), lng: k.getLng() });
  const zoomToLevel = (z) => Math.max(1, Math.min(14, Math.round(20 - z)));
  const levelToZoom = (lv) => 20 - lv;
  /** 지도 위 요소를 누름 (지도 빈 곳 누름과 구분하려고 시각을 남김) */
  const markLayerTap = () => { if (window.GreenWalkApp) window.GreenWalkApp.layerTapAt = Date.now(); };

  class Point {
    constructor(x, y) { this.x = x; this.y = y; }
    distanceTo(p) { return Math.hypot(p.x - this.x, p.y - this.y); }
  }

  // ───────────────────────── 지도 ─────────────────────────
  class KMap {
    constructor(el, opts) {
      const o = opts || {};
      this._el = typeof el === "string" ? document.getElementById(el) : el;
      this._k = new (K().Map)(this._el, { center: new (K().LatLng)(37.5459669, 126.83657), level: 3 });
      if (o.zoomControl) this._k.addControl(new (K().ZoomControl)(), K().ControlPosition.RIGHT);
      this._panes = {};
      this.attributionControl = { addAttribution() {}, removeAttribution() {} }; // 카카오 로고는 지도에 기본으로 있음
    }
    setView(c, zoom) {
      if (zoom != null) this._k.setLevel(zoomToLevel(zoom));
      this._k.setCenter(toLL(c));
      return this;
    }
    getZoom() { return levelToZoom(this._k.getLevel()); }
    getCenter() { return fromLL(this._k.getCenter()); }
    invalidateSize() { this._k.relayout(); return this; }
    panBy(d) { this._k.panBy(d[0], d[1]); return this; }
    latLngToContainerPoint(ll) {
      const p = this._k.getProjection().containerPointFromCoords(toLL(ll));
      return new Point(p.x, p.y);
    }
    containerPointToLatLng(p) {
      return fromLL(this._k.getProjection().coordsFromContainerPoint(new (K().Point)(p.x, p.y)));
    }
    // 화살표 간격 계산용 (화면 좌표로 충분: 계산 뒤 바로 위경도로 되돌림)
    project(ll) { return this.latLngToContainerPoint(ll); }
    unproject(p) { const ll = this.containerPointToLatLng(p); return [ll.lat, ll.lng]; }
    fitBounds(pts, opts) {
      const o = opts || {};
      const b = new (K().LatLngBounds)();
      (pts || []).forEach((p) => b.extend(toLL(p)));
      const tl = o.paddingTopLeft || [0, 0], br = o.paddingBottomRight || [0, 0];
      this._k.setBounds(b, tl[1], br[0], br[1], tl[0]);
      if (o.maxZoom != null && this._k.getLevel() < zoomToLevel(o.maxZoom)) this._k.setLevel(zoomToLevel(o.maxZoom));
      return this;
    }
    createPane(name) { return (this._panes[name] = { style: {} }); }
    getPane(name) { return this._panes[name] || this.createPane(name); }
    paneZ(name) { const p = this._panes[name]; return (p && Number(p.style.zIndex)) || 400; }
    hasLayer(l) { return !!l && l._map === this; }
    /** Leaflet 이벤트 이름 → 카카오 이벤트 */
    on(types, fn) {
      for (const t of String(types).split(/\s+/)) {
        const add = (name, wrap) => K().event.addListener(this._k, name, wrap || (() => fn({})));
        if (t === "click") add("click", (e) => fn({ latlng: e && e.latLng ? fromLL(e.latLng) : null }));
        else if (t === "dblclick") add("dblclick");
        else if (t === "zoomend") add("zoom_changed");
        else if (t === "zoomstart") add("zoom_start");
        else if (t === "movestart") add("dragstart");
        else if (t === "contextmenu") {
          add("rightclick", (e) => fn({ latlng: fromLL(e.latLng) }));
          this._longPress(fn);
        }
      }
      return this;
    }
    /** 휴대폰 길게 누르기(0.6초, 10px 안) → contextmenu */
    _longPress(fn) {
      let timer = null, start = null;
      const el = this._el;
      const cancel = () => { clearTimeout(timer); timer = null; };
      el.addEventListener("touchstart", (e) => {
        if (e.touches.length !== 1) { cancel(); return; }
        const r = el.getBoundingClientRect();
        start = { x: e.touches[0].clientX - r.left, y: e.touches[0].clientY - r.top };
        cancel();
        timer = setTimeout(() => { timer = null; fn({ latlng: this.containerPointToLatLng(start) }); }, 600);
      }, { passive: true });
      el.addEventListener("touchmove", (e) => {
        if (!timer || !start) return;
        const r = el.getBoundingClientRect();
        const dx = e.touches[0].clientX - r.left - start.x, dy = e.touches[0].clientY - r.top - start.y;
        if (Math.hypot(dx, dy) > 10) cancel();
      }, { passive: true });
      el.addEventListener("touchend", cancel, { passive: true });
      el.addEventListener("touchcancel", cancel, { passive: true });
    }
  }

  // ───────────────────────── 선 ─────────────────────────
  class KPolyline {
    constructor(latlngs, opts) {
      this.options = Object.assign({ color: "#1E6FFF", weight: 3, opacity: 1 }, opts);
      this._lls = (latlngs || []).map(norm);
      this._map = null; this._k = null; this._h = {};
    }
    _kopts() {
      const o = this.options;
      const style = !o.dashArray ? "solid" : String(o.dashArray).startsWith("0.1") ? "shortdot" : "shortdash";
      // 투명한 "누르는 영역" 선도 눌리게 아주 살짝만 보이게
      return { path: this._lls.map(toLL), strokeWeight: o.weight, strokeColor: o.color,
        strokeOpacity: o.opacity === 0 ? 0.01 : o.opacity, strokeStyle: style, zIndex: this._z || 400 };
    }
    addTo(target) {
      if (target instanceof KLayerGroup) { target._add(this); return this; }
      if (this._map === target) return this;
      this.remove();
      this._map = target;
      // 카카오는 모든 선이 누름을 받음 → 투명한 "누르는 영역" 선은 보이는 선들보다 위에 둠 (보이지 않으니 그림은 그대로)
      this._z = target.paneZ(this.options.pane) + (this.options.interactive && this.options.opacity === 0 ? 50 : 0);
      this._k = new (K().Polyline)(Object.assign({ map: target._k }, this._kopts()));
      this._bind();
      return this;
    }
    remove() {
      if (this._k) this._k.setMap(null);
      this._k = null; this._map = null;
      return this;
    }
    setLatLngs(l) {
      this._lls = (l || []).map(norm);
      if (this._k) this._k.setPath(this._lls.map(toLL));
      return this;
    }
    getLatLngs() { return this._lls.map((a) => ({ lat: a[0], lng: a[1] })); }
    setStyle(s) {
      const before = JSON.stringify([this.options.color, this.options.weight, this.options.opacity]);
      Object.assign(this.options, s);
      if (this._k && JSON.stringify([this.options.color, this.options.weight, this.options.opacity]) !== before) {
        this._k.setOptions({ strokeWeight: this.options.weight, strokeColor: this.options.color,
          strokeOpacity: this.options.opacity === 0 ? 0.01 : this.options.opacity });
      }
      return this;
    }
    on(t, fn) { (this._h[t] = this._h[t] || []).push(fn); this._bind(); return this; }
    _bind() {
      if (!this._k || this._bound === this._k || !this._h.click || this.options.interactive === false) return;
      this._bound = this._k;
      K().event.addListener(this._k, "click", (e) => {
        markLayerTap();
        this._h.click.forEach((f) => f({ latlng: e && e.latLng ? fromLL(e.latLng) : null }));
      });
    }
  }

  // ───────────────────────── 아이콘(말풍선·알약·핀) = CustomOverlay ─────────────────────────
  class KMarker {
    constructor(ll, opts) {
      this.options = Object.assign({}, opts);
      this._ll = norm(ll);
      this._icon = this.options.icon || null;
      this._z = this.options.zIndexOffset || 0;
      this._h = {}; this._map = null; this._k = null;
    }
    _content() {
      const ic = this._icon || { html: "", iconSize: [0, 0], className: "" };
      const el = document.createElement("div");
      el.className = ic.className || "";
      el.style.width = (ic.iconSize ? ic.iconSize[0] : 0) + "px";
      el.style.height = (ic.iconSize ? ic.iconSize[1] : 0) + "px";
      el.innerHTML = ic.html || "";
      if (this.options.title) el.title = this.options.title;
      if (this._h.click && this.options.interactive !== false) {
        el.style.cursor = "pointer";
        el.addEventListener("click", (e) => { e.stopPropagation(); markLayerTap(); this._h.click.forEach((f) => f({})); });
      } else {
        el.style.pointerEvents = "none";
      }
      return el;
    }
    _anchor() {
      const ic = this._icon;
      if (!ic || !ic.iconSize || !ic.iconSize[0] || !ic.iconAnchor) return [0.5, 0.5];
      return [ic.iconAnchor[0] / ic.iconSize[0], ic.iconAnchor[1] / ic.iconSize[1]];
    }
    addTo(target) {
      if (target instanceof KLayerGroup) { target._add(this); return this; }
      if (this._map === target) return this;
      this.remove();
      this._map = target;
      const a = this._anchor();
      this._k = new (K().CustomOverlay)({ map: target._k, position: toLL(this._ll), content: this._content(),
        xAnchor: a[0], yAnchor: a[1], zIndex: this._z, clickable: !!this._h.click && this.options.interactive !== false });
      return this;
    }
    remove() {
      if (this._k) this._k.setMap(null);
      this._k = null; this._map = null;
      return this;
    }
    setIcon(ic) {
      this._icon = ic;
      if (this._map) { const m = this._map; this.remove(); this.addTo(m); } // 크기·기준점이 바뀌므로 다시 만듦
      return this;
    }
    setZIndexOffset(z) { this._z = z; if (this._k) this._k.setZIndex(z); return this; }
    setLatLng(ll) { this._ll = norm(ll); if (this._k) this._k.setPosition(toLL(this._ll)); return this; }
    getLatLng() { return { lat: this._ll[0], lng: this._ll[1] }; }
    on(t, fn) {
      (this._h[t] = this._h[t] || []).push(fn);
      if (this._map) { const m = this._map; this.remove(); this.addTo(m); }
      return this;
    }
  }

  class KLayerGroup {
    constructor() { this._l = []; this._map = null; }
    addTo(map) { this._map = map; this._l.forEach((l) => l.addTo(map)); return this; }
    _add(l) { this._l.push(l); if (this._map) l.addTo(this._map); }
    clearLayers() { this._l.forEach((l) => l.remove()); this._l = []; return this; }
    getLayers() { return this._l.slice(); }
  }

  /** 정확도 원 */
  class KCircle {
    constructor(ll, o) { this._ll = norm(ll); this.options = Object.assign({}, o); this._k = null; this._map = null; }
    addTo(map) {
      const o = this.options;
      this._map = map;
      this._k = new (K().Circle)({ map: map._k, center: toLL(this._ll), radius: o.radius || 10,
        strokeWeight: o.weight || 1, strokeColor: o.color, strokeOpacity: 1, fillColor: o.fillColor || o.color,
        fillOpacity: o.fillOpacity == null ? 0.2 : o.fillOpacity, zIndex: 300 });
      return this;
    }
    setLatLng(ll) { this._ll = norm(ll); if (this._k) this._k.setPosition(toLL(this._ll)); return this; }
    setRadius(r) { this.options.radius = r; if (this._k) this._k.setRadius(r); return this; }
    remove() { if (this._k) this._k.setMap(null); this._k = null; this._map = null; return this; }
  }

  const ME_SIZE = 16;
  window.GreenWalkKakaoL = {
    engine: "kakao",
    map: (el, o) => new KMap(el, o),
    polyline: (l, o) => new KPolyline(l, o),
    marker: (ll, o) => new KMarker(ll, o),
    divIcon: (o) => Object.assign({ className: "", html: "", iconSize: [0, 0], iconAnchor: [0, 0] }, o),
    layerGroup: () => new KLayerGroup(),
    circle: (ll, o) => new KCircle(ll, o),
    // 현재 위치 점 (흰 테두리 파란 점) — 모양은 style.css .me-dot
    circleMarker: (ll) => new KMarker(ll, { zIndexOffset: 1300, interactive: false,
      icon: { className: "me-icon", html: '<div class="me-dot"></div>', iconSize: [ME_SIZE, ME_SIZE], iconAnchor: [ME_SIZE / 2, ME_SIZE / 2] } }),
    point: (x, y) => new Point(x, y),
    tileLayer: () => ({ addTo() { return this; } }), // 카카오 지도는 타일을 직접 그림
    DomEvent: { stopPropagation() {} },
    Polyline: KPolyline, Marker: KMarker,
  };

  /**
   * 카카오맵 SDK 불러오기: 키·도메인이 맞는지 작은 숨은 지도로 타일이 실제로 오는지까지 확인.
   * timeoutMs(3초) 안에 안 되면 false (→ Leaflet 지도로 대신)
   */
  window.loadKakaoMaps = function (key, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      let probe = null;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (probe) probe.remove();
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), timeoutMs || 3000);
      if (!key) { finish(false); return; }
      const s = document.createElement("script");
      s.src = "https://dapi.kakao.com/v2/maps/sdk.js?appkey=" + encodeURIComponent(key) + "&autoload=false";
      s.onerror = () => finish(false);
      s.onload = () => {
        if (!window.kakao || !window.kakao.maps || typeof window.kakao.maps.load !== "function") { finish(false); return; }
        window.kakao.maps.load(() => {
          try {
            probe = document.createElement("div");
            probe.style.cssText = "position:fixed;left:-400px;top:0;width:160px;height:160px;";
            document.body.appendChild(probe);
            const m = new (K().Map)(probe, { center: new (K().LatLng)(37.5459669, 126.83657), level: 3 });
            K().event.addListener(m, "tilesloaded", () => finish(true));
          } catch (e) {
            finish(false);
          }
        });
      };
      document.head.appendChild(s);
    });
  };
})();
