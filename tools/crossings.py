"""
OpenStreetMap 횡단보도 → crossings.json (집 → 시작점 골목길 비교용)
보내는 것: 동네 전체 고정 범위(bbox)뿐 (집 좌표 아님). 사용: python tools/crossings.py
데이터: © OpenStreetMap contributors (ODbL)
"""
import json, math, sys, time, urllib.parse, urllib.request

BBOX = (37.538, 126.822, 37.562, 126.848)  # 남, 서, 북, 동 — 강서로 ①~⑤ 주변 동네 전체
Q = ('[out:json][timeout:60];(node["highway"="crossing"]({b});way["footway"="crossing"]({b}););out geom tags;'
     .format(b=",".join(map(str, BBOX))))


def fetch():
    body = urllib.parse.urlencode({"data": Q}).encode()
    for i in range(5):
        try:
            req = urllib.request.Request("https://overpass-api.de/api/interpreter", body, {"User-Agent": "greenwalk-dev"})
            return json.load(urllib.request.urlopen(req, timeout=90))
        except Exception as e:  # 502·504 (서버 꽉 참) → 잠깐 쉬고 다시
            print("다시 시도", i + 1, e, file=sys.stderr)
            time.sleep(10 * (i + 1))
    raise SystemExit("Overpass 실패")


def main():
    d = fetch()
    out = []
    for e in d["elements"]:
        t = e.get("tags", {})
        if e["type"] == "node":
            lat, lon = e["lat"], e["lon"]
        else:
            g = e["geometry"]
            lat, lon = sum(p["lat"] for p in g) / len(g), sum(p["lon"] for p in g) / len(g)
        signal = t.get("crossing") == "traffic_signals" or t.get("crossing:signals") == "yes" or t.get("crossing") == "signals"
        k = math.cos(math.radians(lat)) * 111195
        # 같은 횡단보도(노드·길)가 8m 안에 겹치면 하나만
        if any(math.hypot((lat - q[0]) * 111195, (lon - q[1]) * k) < 8 for q in out):
            continue
        out.append([round(lat, 7), round(lon, 7), 1 if signal else 0])
    out.sort()
    doc = {"source": "OpenStreetMap contributors (ODbL), Overpass " + time.strftime("%Y-%m-%d"),
           "bbox": BBOX, "fields": ["lat", "lon", "signal(1=신호등 있음)"], "crossings": out}
    with open("crossings.json", "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    print(len(out), "개, 신호등", sum(c[2] for c in out))


if __name__ == "__main__":
    main()
