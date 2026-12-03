# T-Data "신호제어기 신호 및 잔여시간 정보" 압축파일에서
# 원하는 교차로(기본: 우장산역 1179)의 줄만 뽑아 작은 CSV로 저장합니다.
#
# 사용법 (명령 프롬프트 / VS Code 터미널):
#   python filter_1179.py "다운받은파일.zip"
#   python filter_1179.py "다운받은파일.zip" 1179 1411      <- 여러 교차로도 가능
#
# 결과: 같은 폴더에 intersections_<ID들>.csv 가 생깁니다.

import csv, io, sys, zipfile, time

ID_HEADER_HINTS = ("itstid", "crsrdid", "교차로id", "교차로아이디", "교차로_id")


def open_text(raw):
    """UTF-8로 먼저 읽어보고, 안 되면 CP949(한글 윈도우)로 읽습니다."""
    head = raw.peek(4096) if hasattr(raw, "peek") else b""
    for enc in ("utf-8-sig", "cp949"):
        try:
            head.decode(enc)
            return io.TextIOWrapper(raw, encoding=enc, errors="replace", newline="")
        except UnicodeDecodeError:
            continue
    return io.TextIOWrapper(raw, encoding="cp949", errors="replace", newline="")


def main():
    if len(sys.argv) < 2:
        print('사용법: python filter_1179.py "파일.zip" [교차로ID ...]')
        sys.exit(1)
    path = sys.argv[1]
    ids = set(sys.argv[2:]) or {"1179"}
    out_name = "intersections_" + "_".join(sorted(ids)) + ".csv"

    zf = zipfile.ZipFile(path)
    members = [m for m in zf.namelist() if m.lower().endswith((".csv", ".txt"))]
    print("압축 안의 파일:", members)

    written = 0
    header_written = False
    start = time.time()
    with open(out_name, "w", encoding="utf-8-sig", newline="") as out:
        writer = csv.writer(out)
        for name in members:
            with zf.open(name) as raw:
                reader = csv.reader(open_text(io.BufferedReader(raw)))
                header = next(reader, None)
                if header is None:
                    continue
                low = [h.strip().lower().replace(" ", "").replace("_", "") for h in header]
                id_cols = [i for i, h in enumerate(low) if any(k in h for k in ID_HEADER_HINTS)]
                print(f"[{name}] 첫 줄(항목 이름): {header[:12]} ...")
                print(f"[{name}] 교차로 ID 칸으로 쓸 위치: {[header[i] for i in id_cols] or '못 찾음 -> 모든 칸에서 검색'}")
                if not header_written:
                    writer.writerow(header)
                    header_written = True
                for n, row in enumerate(reader, 1):
                    cells = [row[i] for i in id_cols if i < len(row)] if id_cols else row
                    if any(c.strip() in ids for c in cells):
                        writer.writerow(row)
                        written += 1
                    if n % 2_000_000 == 0:
                        print(f"  {n:,}줄 확인, {written:,}줄 저장 ({time.time()-start:.0f}초)")

    print(f"\n완료: {written:,}줄을 {out_name} 에 저장했습니다.")
    if written == 0:
        print("한 줄도 못 찾았어요. 위에 출력된 '첫 줄(항목 이름)'을 캡처해서 보여주세요.")


if __name__ == "__main__":
    main()
