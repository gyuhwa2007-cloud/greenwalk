/*
 * GreenWalk 테스트 모음. test.html 이 불러서 실행합니다.
 * runGreenWalkTests(C = GreenWalkCalc(geo·signal·route·guide.js), T = GreenWalkTData, CFG = GREENWALK_CONFIG, check)
 * 실제 네트워크 호출은 하지 않습니다(T-Data 응답은 가짜 데이터).
 */
(function (root) {
  "use strict";

  function runGreenWalkTests(C, T, CFG, check, realTable, skip, sources) {
    const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
    const J = (x) => JSON.stringify(x);

    // ── 테스트용 신호표 (signal_table.json v3 과 같은 구조) ──
    // v3({ 교차로: { 방향: { "07": 신호 값 } } }) → 평일 07:00–08:00 구간, "all" → 하루 전체 구간
    const P = (cycle_sec, green_sec, phase_sec) => ({ cycle_sec, green_sec, phase_sec });
    const v3 = (spec) => ({ version: 3, crosswalks: Object.entries(spec).map(([id, dirs]) => ({ id: Number(id),
      directions: Object.fromEntries(Object.entries(dirs).map(([dir, hours]) => [dir, { actuated: false, schedules: {
        weekday: Object.entries(hours).map(([h, p]) => Object.assign(h === "all" ? { from_sec: 0, to_sec: 86400 }
          : { from_sec: Number(h) * 3600, to_sec: (Number(h) + 1) * 3600 }, p)),
        saturday: [], sunday: [] } }])) })) });
    const table = v3({
      1: { X: { "07": P(100, 20, 0), "08": P(100, 20, 50) } },   // 07시: 100초 주기, 0초에 초록 시작, 20초 유지 / 08시: 위상 50
      3: { Z: { all: P(100, 5, 0) } },                            // 초록불이 늘 짧음
      // 횡단보도 2개 연결 테스트용
      10: { A: { "07": P(100, 30, 0) } },
      11: { B: { "07": P(100, 30, 50) } },
      // 사거리 순서 비교 테스트용 (같은 교차로 20, 방향 4개)
      20: { N: { "07": P(100, 30, 0) }, E: { "07": P(100, 30, 50) }, W: { "07": P(100, 30, 0) }, S: { "07": P(100, 30, 15) } },
    });
    const H7 = 7 * 3600, H8 = 8 * 3600;
    // 신호 모델·건너기·경로 계산 도우미 (평일 표)
    const MF = (tbl) => (id, dir) => C.makeSignalModel(tbl, id, dir);
    const cross = (id, dir, arrive, crossSec, marginSec) =>
      C.crossingWithModel(C.makeSignalModel(table, id, dir), arrive, crossSec + (marginSec || 0));
    const CR = (rt, tbl, v, t, o) => C.computeRoute(rt, v, t, Object.assign({ modelFor: MF(tbl) }, o));
    const ALL = (rts, tbl, v, t, o) => C.sortResults(rts.map((rt) => CR(rt, tbl, v, t, o)));

    // ════════════════ 1번째 버전 테스트 (그대로 유지) ════════════════
    check("mod 음수", C.mod(-10, 150) === 140, C.mod(-10, 150));
    check("KST 자정 = UTC 15시", near(C.kstSecondsOfDay(new Date(Date.UTC(2026, 0, 1, 15, 0, 0))), 0));
    check("KST 09:30", near(C.kstSecondsOfDay(new Date(Date.UTC(2026, 0, 1, 0, 30, 0))), 9.5 * 3600));
    check("formatDuration", C.formatDuration(125) === "2분 5초" && C.formatDuration(40) === "40초" && C.formatDuration(120) === "2분");
    check("km/h - m/s", near(C.kmhToMps(3.6), 1) && near(C.mpsToKmh(1), 3.6));
    const deg = C.haversineMeters(37, 127, 38, 127);
    check("하버사인 위도 1도 ≈ 111km", deg > 110000 && deg < 112500, deg);
    check("평균 속도", near(C.averageSpeed([1, 1.2, 1.4]), 1.2));

    const yp = { cycle_sec: 150, green_sec: 36, phase_sec: 105.7 };
    let st = C.signalStateAt(yp, 105.7);
    check("초록 시작 순간 남은 36초", st.isGreen && near(st.remaining, 36));
    st = C.signalStateAt(yp, 105.7 + 36);
    check("초록 끝난 순간 = 빨간불, 다음 초록 +150", !st.isGreen && near(st.nextGreenStart, 255.7));
    st = C.signalStateAt(yp, 0);
    check("phase 이전 시각도 주기 계산 (0초는 빨간불)", !st.isGreen && near(st.nextGreenStart, 105.7), J(st));
    st = C.signalStateAt(yp, 105.7 - 150 + 10);
    check("이전 주기의 초록 (음수 방향)", st.isGreen && near(st.remaining, 26));

    let r = cross(1, "X", H7 + 5, 10);
    check("초록 남은 시간 충분 → 대기 0", r.ok && near(r.wait, 0) && !r.missedShortGreen, J(r));
    r = cross(1, "X", H7 + 15, 10);
    check("초록 남았지만 부족 → 다음 초록까지 대기(85초)", r.ok && near(r.wait, 85) && r.missedShortGreen, J(r));
    r = cross(1, "X", H7 + 10, 10);
    check("남은 초록 = 필요 시간 → 바로 건넘", r.ok && near(r.wait, 0));
    r = cross(1, "X", H7, 10);
    check("건너기 계산: 실시간 없으면 신호표(예상)", r.ok && near(r.crossStart, H7) && r.source === "table");
    r = cross(1, "X", H7 + 30, 10);
    check("빨간불 → 다음 초록까지 대기(70초)", r.ok && near(r.wait, 70) && !r.missedShortGreen && !r.arrivalState.isGreen);
    r = cross(1, "X", H7 + 3590, 10);
    check("정시를 넘기면 새 시간대 신호로 계산 (08:00:50 건넘)", r.ok && near(r.crossStart, H8 + 50) && near(r.wait, 60), J(r));
    r = cross(3, "Z", 10 * 3600, 10);
    check("초록불이 항상 짧으면 계산 실패(뛰라고 하지 않음)", !r.ok, J(r));

    const route = { id: "R", name: "테스트", segments: [
      { type: "walk", label: "집→횡단", distance_m: 100 },
      { type: "crosswalk", label: "횡단", crosswalk_id: 1, direction: "X", length_m: 10 },
      { type: "walk", label: "횡단→교회", distance_m: 50 },
    ] };
    let rr = CR(route, table, 1, H7);
    check("경로: 도착 순간 초록 시작 → 대기 0, 총 160초", rr.ok && near(rr.totalWait, 0) && near(rr.totalSec, 160), J(rr));
    rr = CR(route, table, 1, H7 + 30);
    check("경로: 빨간불 대기 70초, 총 230초", rr.ok && near(rr.totalWait, 70) && near(rr.totalSec, 230), J(rr));
    check("경로: 횡단보도 도착 시각", near(rr.steps[1].arrive, H7 + 130) && near(rr.steps[1].crossStart, H7 + 200));

    const broken = { id: "B", name: "빈 거리", segments: [{ type: "walk", label: "집→?", distance_m: null }] };
    check("거리 빈 값 → 오류", !CR(broken, table, 1, H7).ok);

    const fast = { id: "F", name: "짧은 길", segments: [{ type: "walk", label: "직진", distance_m: 100 }] };
    const all = ALL([broken, route, fast], table, 1, H7);
    check("정렬: 빠른 경로 먼저, 실패 경로 맨 뒤",
      all[0].route.id === "F" && all[1].route.id === "R" && all[2].route.id === "B",
      all.map((x) => x.route.id).join(","));

    // ════════════════ 2번째 버전: 여유 시간 5초 ════════════════
    r = cross(1, "X", H7 + 5, 10, 5);       // 남은 15 ≥ 10+5
    check("여유 5초: 남은 15초 = 10+5 → 바로 건넘", r.ok && near(r.wait, 0), J(r));
    r = cross(1, "X", H7 + 6, 10, 5);       // 남은 14 < 15
    check("여유 5초: 남은 14초 < 10+5 → 다음 초록(94초 대기)", r.ok && near(r.wait, 94) && r.missedShortGreen, J(r));

    // ════════════════ 횡단보도 2개 연결 계산 ════════════════
    const chain = { id: "CH", name: "두 개", segments: [
      { type: "walk", label: "출발→①", distance_m: 100 },
      { type: "crosswalk", key: "a", label: "①", crosswalk_id: 10, direction: "A", length_m: 10 },
      { type: "walk", label: "①→②", distance_m: 20 },
      { type: "crosswalk", key: "b", label: "②", crosswalk_id: 11, direction: "B", length_m: 10 },
      { type: "walk", label: "②→교회", distance_m: 30 },
    ] };
    rr = CR(chain, table, 1, H7, { marginSec: 5 });
    // ① 07:01:40 도착 초록 시작 → 바로, ② 07:02:10 도착(위상 50 → 빨간불) → 07:02:30 까지 20초 대기
    check("2개 연결: ① 바로, ② 20초 대기, 총 190초",
      rr.ok && near(rr.steps[1].wait, 0) && near(rr.steps[3].arrive, H7 + 130) &&
      near(rr.steps[3].wait, 20) && near(rr.totalSec, 190) && near(rr.totalWait, 20), J(rr));
    rr = CR(chain, table, 1, H7 + 80, { marginSec: 5 });
    // ① 07:03:00 도착 빨간불 → 20초 대기 → 07:03:20 건넘 → ② 도착 07:03:50 (대기 반영)
    check("2개 연결: 첫 번째 대기 시간이 두 번째 도착 시각에 반영됨",
      rr.ok && near(rr.steps[1].wait, 20) && near(rr.steps[3].arrive, H7 + 230) &&
      near(rr.steps[3].wait, 20) && near(rr.arriveSod, H7 + 290) && near(rr.totalWait, 40), J(rr));

    // ════════════════ config 펼치기 + 건너는 순서 비교 ════════════════
    const tcfg = {
      church: { lat: 37.5, lon: 127.0 },
      crosswalks: {
        n: { label: "북쪽 강서로", short: "북쪽 강서로", crosswalk_id: 20, direction: "N", length_m: 10, lat: 37.5010, lon: 127.0, axis: "ew" },
        e: { label: "동쪽 옆길", short: "동쪽 옆길", crosswalk_id: 20, direction: "E", length_m: 10, lat: 37.5008, lon: 127.0002, axis: "ns" },
        w: { label: "서쪽 옆길", short: "서쪽 옆길", crosswalk_id: 20, direction: "W", length_m: 10, lat: 37.5008, lon: 126.9998, axis: "ns" },
        s: { label: "남쪽 강서로", short: "남쪽 강서로", crosswalk_id: 20, direction: "S", length_m: 10, lat: 37.5006, lon: 127.0, axis: "ew" },
      },
      routes: [
        { id: "B-1", name: "경로 B-1", segments: [
          { type: "walk", label: "출발→북", distance_m: 100 }, { type: "crosswalk", ref: "n" },
          { type: "walk", label: "북→동", distance_m: 10 }, { type: "crosswalk", ref: "e" },
          { type: "walk", label: "동→교회", distance_m: 50 }] },
        { id: "B-2", name: "경로 B-2", segments: [
          { type: "walk", label: "출발→서", distance_m: 100 }, { type: "crosswalk", ref: "w" },
          { type: "walk", label: "서→남", distance_m: 10 }, { type: "crosswalk", ref: "s" },
          { type: "walk", label: "남→교회", distance_m: 50 }] },
      ],
    };
    const troutes = C.resolveRoutes(tcfg);
    check("resolveRoutes: ref → 횡단보도 값 채움",
      troutes[1].segments[1].key === "w" && troutes[1].segments[1].crosswalk_id === 20 &&
      troutes[1].segments[1].direction === "W" && troutes[1].segments[1].length_m === 10, J(troutes[1].segments[1]));
    let threw = false;
    try { C.resolveRoutes({ crosswalks: {}, routes: [{ id: "X", segments: [{ type: "crosswalk", ref: "없음" }] }] }); }
    catch (e) { threw = true; }
    check("resolveRoutes: 없는 횡단보도 → 오류", threw);

    const tres = ALL(troutes, table, 1, H7, { marginSec: 5 });
    // B-1: 북 07:01:40 바로 → 동 07:02:00 도착(빨간불) → 07:02:30 → 교회 07:03:30
    // B-2: 서 07:01:40 바로 → 남 07:02:00 도착(초록 25초 남음) → 바로 → 교회 07:03:00
    check("순서 비교: B-2(서쪽 옆길 먼저)가 30초 빠름 → 먼저 정렬",
      tres[0].route.id === "B-2" && near(tres[0].arriveSod, H7 + 180) && near(tres[1].arriveSod, H7 + 210),
      tres.map((x) => `${x.route.id}@${x.arriveSod - H7}`).join(","));

    // ════════════════ 남은 경로 (GPS 진행) ════════════════
    const b2 = troutes[1], b1 = troutes[0];
    let rem = C.remainingRoute(b2, [], null, tcfg.church);
    check("남은 경로: 진행 없음·GPS 없음 → 그대로", !rem.invalid && rem.route.segments.length === 5 && rem.next.key === "w" && rem.distanceToNext === null);
    rem = C.remainingRoute(b2, ["w"], null, tcfg.church);
    check("남은 경로: 서쪽 옆길 건넌 뒤 → 남쪽 강서로부터", !rem.invalid && rem.next.key === "s" && rem.route.segments.length === 3 && rem.route.segments[0].distance_m === 10, J(rem.route.segments.map((s) => s.label)));
    check("남은 경로: B-1 은 서쪽 옆길을 건너면 쓸 수 없음", C.remainingRoute(b1, ["w"], null, tcfg.church).invalid);
    check("남은 경로: 앞 횡단보도를 건너뛰고 뒤만 건넌 경우 → 쓸 수 없음", C.remainingRoute(b1, ["e"], null, tcfg.church).invalid);
    const pos100 = { lat: tcfg.crosswalks.w.lat + 100 / 111320 * 1, lon: tcfg.crosswalks.w.lon };
    rem = C.remainingRoute(b2, [], pos100, tcfg.church, 1.2);
    check("남은 경로: GPS 직선 100m × 1.2 = 약 120m",
      near(rem.distanceToNext, 120, 1) && rem.route.segments[0].fromGps && near(rem.route.segments[0].distance_m, 120, 1), rem.distanceToNext);
    rem = C.remainingRoute(b2, ["w", "s"], tcfg.church, tcfg.church);
    check("남은 경로: 다 건넜으면 다음=도착지", !rem.invalid && rem.next === null && near(rem.distanceToNext, 0));

    // ════════════════ 실시간 요청할 교차로 고르기 (호출 줄이기) ════════════════
    const mixed = [
      { ok: true, route: { id: "P" }, steps: [
        { type: "walk" }, { type: "crosswalk", crosswalkId: 21179 }, { type: "walk" }, { type: "crosswalk", crosswalkId: 1179 }] },
      { ok: true, route: { id: "Q" }, steps: [
        { type: "crosswalk", crosswalkId: 1179 }, { type: "walk" }, { type: "crosswalk", crosswalkId: 915 }] },
      { ok: false, route: { id: "R" }, invalid: true },
    ];
    check("요청 교차로: 결과 보기 → 남은 경로 교차로 전부(중복 제거·정렬)",
      C.signalIdsToPoll(mixed, mixed[0], false).join(",") === "915,1179,21179", C.signalIdsToPoll(mixed, mixed[0], false).join(","));
    check("요청 교차로: 걷는 중 → 추천 경로의 다음 횡단보도 교차로 하나만",
      C.signalIdsToPoll(mixed, mixed[0], true).join(",") === "21179" && C.signalIdsToPoll(mixed, mixed[1], true).join(",") === "1179");
    const doneRes = { ok: true, route: { id: "D" }, steps: [{ type: "walk" }] };
    check("요청 교차로: 남은 횡단보도 없음 → 호출 안 함",
      C.signalIdsToPoll([doneRes], doneRes, true).length === 0 && C.signalIdsToPoll([doneRes], doneRes, false).length === 0);
    check("요청 교차로: 추천 경로 없음 → 걷는 중엔 호출 안 함", C.signalIdsToPoll(mixed, null, true).length === 0);
    const six = [[3162, 1179], [1091, 1179], [21179, 1179], [1179, 1179], [1179, 915], [77, 1179]].map((ids, i) => ({
      ok: true, route: { id: "R" + i }, steps: ids.map((id) => ({ type: "crosswalk", crosswalkId: id })) }));
    check("요청 교차로: 결과 보기는 최대 5곳 (한 번 요청 한도)",
      C.signalIdsToPoll(six.slice(0, 5), null, false).join(",") === "915,1091,1179,3162,21179" &&
      C.signalIdsToPoll(six, null, false).length === 5, C.signalIdsToPoll(six, null, false).join(","));
    check("요청 교차로: 걷는 중엔 6개 경로여도 다음 횡단보도 하나", C.signalIdsToPoll(six, six[0], true).join(",") === "3162");
    // 테스트 경로로: 서쪽 옆길(w)을 건넌 뒤에는 B-1 이 빠지고 B-2 의 남은 횡단보도(교차로 20)만
    const afterW = ALL(
      troutes.map((rt) => C.remainingRoute(rt, ["w"], null, tcfg.church)).filter((x) => !x.invalid).map((x) => x.route),
      table, 1, H7, { marginSec: 5 });
    check("요청 교차로: 건넌 뒤에는 남은 횡단보도만", C.signalIdsToPoll(afterW, afterW[0], false).join(",") === "20");

    // ════════════════ 하루 호출 한도 ════════════════
    check("KST 날짜: UTC 14:59 → 같은 날, 15:00 → 다음 날",
      C.kstDateString(Date.UTC(2026, 11, 3, 14, 59)) === "2026-12-03" && C.kstDateString(Date.UTC(2026, 11, 3, 15, 0)) === "2026-12-04");
    let rec = null;
    rec = C.addCallCount(rec, "2026-12-03", 3);
    rec = C.addCallCount(rec, "2026-12-03", 1);
    check("호출 수: 교차로 수만큼 더함 (3 + 1 = 4)", C.countForDate(rec, "2026-12-03") === 4, J(rec));
    rec = C.addCallCount(rec, "2026-12-04", 2);
    check("호출 수: 날짜가 바뀌면 0부터", rec.date === "2026-12-04" && rec.count === 2 && C.countForDate(rec, "2026-12-03") === 0);
    check("호출 수: 기록 없음/깨짐 → 0", C.countForDate(null, "2026-12-03") === 0 && C.countForDate({ date: "2026-12-03", count: "x" }, "2026-12-03") === 0);
    check("한도: 897 + 3 = 900 → 허용", C.canCallApi(897, 3, 900));
    check("한도: 898 + 3 = 901 → 그만 (900 넘음)", !C.canCallApi(898, 3, 900));
    check("한도: 900 + 1 → 그만", !C.canCallApi(900, 1, 900) && C.canCallApi(899, 1, 900));

    // ════════════════ 제자리 판단 (5분, 30m) ════════════════
    const M = 60000, base0 = 1000000, lat0 = 37.548, lon0 = 126.836;
    const at = (min, northM) => ({ t: base0 + min * M, lat: lat0 + northM / 111320, lon: lon0 });
    let smp = [0, 1, 2, 3, 4, 5].map((mn) => at(mn, mn % 2 ? 10 : 0));   // 5분 동안 10m 안에서 흔들림
    check("제자리: 5분 동안 30m 안 → 쉼", C.isStationary(smp, base0 + 5 * M, { windowMs: 5 * M, radiusM: 30 }));
    check("제자리: 아직 5분이 안 됨 → 계속 부름", !C.isStationary(smp.slice(0, 4), base0 + 3 * M, { windowMs: 5 * M, radiusM: 30 }));
    check("제자리: 다시 40m 움직이면 → 바로 다시 부름",
      !C.isStationary(smp.concat([at(5.1, 40)]), base0 + 5.1 * M, { windowMs: 5 * M, radiusM: 30 }));
    const walkS = [0, 1, 2, 3, 4, 5].map((mn) => at(mn, mn * 60));          // 1분에 60m 걷기
    check("제자리: 걷는 중이면 → 계속 부름", !C.isStationary(walkS, base0 + 5 * M, { windowMs: 5 * M, radiusM: 30 }));
    check("제자리: 5분 넘게 새 위치가 없으면(안 움직임) → 쉼", C.isStationary([at(0, 0)], base0 + 6 * M, { windowMs: 5 * M, radiusM: 30 }));
    check("제자리: 위치 기록이 전혀 없으면 → 판단 안 함(계속 부름)", !C.isStationary([], base0, { windowMs: 5 * M, radiusM: 30 }));
    const pr = C.pruneSamples([at(0, 0), at(1, 0), at(7, 0), at(8, 0)], base0 + 8 * M, 5 * M);
    check("위치 기록 정리: 5분 밖은 1개만 남김", pr.length === 3 && pr[0].t === base0 + 1 * M, J(pr.map((s) => (s.t - base0) / M)));

    // ════════════════ B. 예상 모드 신뢰도 (신호표 v3: 요일 종류별 구간) ════════════════
    const seg = (from, to, cycle, phase, green) => ({ from, to,
      from_sec: Number(from.slice(0, 2)) * 3600 + Number(from.slice(3)) * 60,
      to_sec: Number(to.slice(0, 2)) * 3600 + Number(to.slice(3)) * 60,
      cycle_sec: cycle, phase_sec: phase, green_sec: green });
    const stable = {
      version: 3,
      crosswalks: [
        { id: 30, directions: { P: { actuated: false, schedules: {
          weekday: [seg("07:00", "08:00", 100, 0, 30), seg("08:00", "09:00", 120, 0, 30), seg("10:00", "11:00", 100, 0, 30)],
          saturday: [seg("07:00", "09:00", 100, 50, null), seg("09:00", "10:00", 100, 0, 40)],
          sunday: [] } } } },
        { id: 31, directions: { Q: { actuated: true, schedules: {
          weekday: [seg("07:00", "09:00", 100, 0, 30)], saturday: [], sunday: [] } } } },
      ],
    };
    check("요일 종류: 월~금 weekday, 토 saturday, 일 sunday",
      ["mon", "tue", "wed", "thu", "fri"].every((d) => C.dayTypeOf(d) === "weekday") &&
      C.dayTypeOf("sat") === "saturday" && C.dayTypeOf("sun") === "sunday");
    let sg = C.scheduleSegment(stable, 30, "P", "weekday", H7 + 3599);
    check("새 형식 읽기: from_sec ≤ 지금 < to_sec 인 구간의 cycle·phase·green",
      sg && sg.params.cycle_sec === 100 && sg.params.green_sec === 30 && sg.params.phase_sec === 0 && sg.untilSod === H8, J(sg));
    sg = C.scheduleSegment(stable, 30, "P", "weekday", H8);
    check("새 형식 읽기: 구간 경계(08:00:00)는 다음 구간 (to_sec 는 포함 안 함)", sg && sg.params.cycle_sec === 120 && sg.fromSod === H8, J(sg));
    check("새 형식 읽기: 구간 밖(09:30) → null", C.scheduleSegment(stable, 30, "P", "weekday", 9.5 * 3600) === null);
    sg = C.scheduleSegment(stable, 30, "P", "saturday", H7 + 10);
    check("green_sec 가 null → 그 방향 다른 구간 green_sec 중앙값(30,30,30,40 → 30)",
      sg && sg.greenFilled && sg.params.green_sec === 30 && sg.params.phase_sec === 50, J(sg));
    check("하루를 넘는 시각(다음 날 07:30)도 하루 중 초로 찾음",
      (function () { const x = C.scheduleSegment(stable, 30, "P", "weekday", 86400 + H7 + 1800); return x && x.untilSod === 86400 + H8; })());
    check("다음 구간 시작: 09:30 → 10:00, 마지막 구간 뒤 → null",
      C.nextSegmentStart(stable, 30, "P", "weekday", 9.5 * 3600) === 10 * 3600 &&
      C.nextSegmentStart(stable, 30, "P", "weekday", 11 * 3600) === null);
    check("감응식 표시 읽기: directions[DIR].actuated", C.isActuatedDir(stable, 31, "Q") && !C.isActuatedDir(stable, 30, "P"));
    check("힌트: 구간 밖이면 가장 가까운 구간 값 (09:20 → 08:00–09:00 구간 120초)",
      C.scheduleHint(stable, 30, "P", "weekday", 9 * 3600 + 1200).cycle_sec === 120 &&
      C.scheduleHint(stable, 30, "P", "sunday", H7).cycle_sec === 100);
    check("KST 요일: 2026-11-30 07:00 KST = 월요일", C.kstDow(Date.UTC(2026, 10, 29, 22, 0)) === "mon" &&
      C.kstDow(Date.UTC(2026, 11, 5, 15, 0)) === "sun");
    let sm1 = C.makeSignalModel(stable, 30, "P", { dow: "mon" });
    let st1 = sm1.stateAt(H7 + 10);
    check("엄격: 그 요일·시간대 기록 있음 → 숫자 + 예상(신호표)", st1.source === "table" && st1.reliable && st1.isGreen && near(st1.remaining, 20), J(st1));
    check("엄격: 구간 끝(08:00)에서 다시 계산하도록 until = 구간 끝", near(sm1.paramsAt(H7 + 10).until, H8));
    st1 = sm1.stateAt(H8 + 125);
    check("엄격: 08시 구간은 120초 주기 (125초 → 초록 25초 남음)", st1.source === "table" && st1.isGreen && near(st1.remaining, 25), J(st1));
    st1 = sm1.stateAt(9 * 3600 + 10);
    check("구간 밖(09:00~10:00 빈 시간) → 정보 없음 (가까운 구간으로 대신하지 않음)", st1.source === "none" && !st1.reliable, J(st1));
    check("구간 밖: 다음 구간 시작(10:00)에서 다시 계산", near(sm1.paramsAt(9 * 3600 + 10).until, 10 * 3600) &&
      sm1.stateAt(10 * 3600 + 5).source === "table");
    {
      // 빈 구간을 앞뒤 구간으로 채운 "추정" 구간 (build_table.py fill_gaps: filled "same" / "split")
      const ft = { version: 3, crosswalks: [{ id: 40, directions: { F: { actuated: false, schedules: { weekday: [
        { from_sec: H7, to_sec: H8, cycle_sec: 100, green_sec: 20, phase_sec: 0, days_seen: 3 },
        { from_sec: H8, to_sec: 9 * 3600, cycle_sec: 100, green_sec: 20, phase_sec: 1, days_seen: 0, filled: "same" }], saturday: [], sunday: [] } } } }] };
      const fm = C.makeSignalModel(ft, 40, "F", { dow: "mon" });
      const fa = fm.stateAt(H7 + 30), fb = fm.stateAt(H8 + 30);
      check("채운 구간(filled): 신호표처럼 숫자를 쓰되 estimate 표시, 관측 구간은 estimate 아님",
        fa.source === "table" && !fa.estimate && fb.source === "table" && fb.estimate && fb.reliable &&
        C.scheduleSegment(ft, 40, "F", "weekday", H8 + 30).filled === "same" && C.scheduleSegment(ft, 40, "F", "weekday", H7 + 30).filled === null, J([fa, fb]));
      const fx = C.crossingWithModel(fm, H8 + 30, 10), fy = C.crossingWithModel(fm, H7 + 30, 10);
      check("채운 구간에서 건너면 crossing.estimate → 경로 단계·카드 요약 '추정 포함'",
        fx.ok && fx.estimate && fy.ok && !fy.estimate &&
        C.routeSummary({ route: { id: "F", name: "F" }, totalSec: 300, arriveSod: H8, steps: [{ type: "crosswalk", estimate: true }] }, false).estimate &&
        !C.routeSummary({ route: { id: "F", name: "F" }, totalSec: 300, arriveSod: H8, steps: [{ type: "crosswalk" }] }, false).estimate, J([fx, fy]));
    }
    sm1 = C.makeSignalModel(stable, 30, "P", { dow: "sat" });
    st1 = sm1.stateAt(H7 + 55);
    check("토요일 → saturday 표 (위상 50, 55초 → 초록 25초 남음)", st1.source === "table" && st1.isGreen && near(st1.remaining, 25), J(st1));
    sm1 = C.makeSignalModel(stable, 30, "P", { dow: "sun" });
    check("일요일 → sunday 표 (구간 없음 → 정보 없음)", sm1.stateAt(H7 + 10).source === "none");
    sm1 = C.makeSignalModel(stable, 30, "P", { dayType: "saturday" });
    check("요일 종류를 직접 줘도 됨 (dayType)", sm1.stateAt(H7 + 55).source === "table");
    sm1 = C.makeSignalModel(stable, 31, "Q", { dow: "mon" });
    check("actuated: 신호표에 감응식 표시 → 구간이 있어도 신호표 예측 안 씀 → 정보 없음",
      sm1.stateAt(H7 + 10).source === "none" && !sm1.stateAt(H7 + 10).reliable);
    check("평균 대기: 주기 150·초록 30 → 48초", near(C.expectedWait({ cycle_sec: 150, green_sec: 30 }), 48));
    const noTab = { crosswalks: [] };
    const routeNone = { id: "N", name: "정보 없음 경로", segments: [
      { type: "walk", label: "출발→횡단", distance_m: 100 },
      { type: "crosswalk", label: "횡단", crosswalk_id: 99, direction: "Q", length_m: 10 },
      { type: "walk", label: "→교회", distance_m: 50 }] };
    const mfNone = (id, dir) => C.makeSignalModel(noTab, id, dir, { dow: "mon" });
    rr = CR(routeNone, noTab, 1, H7, { marginSec: 5, modelFor: mfNone });
    check("정보 없음: 경로는 평균 대기(48초)로 어림, unreliable 표시",
      rr.ok && rr.unreliable && rr.steps[1].unreliable && rr.steps[1].source === "none" && near(rr.steps[1].wait, 48) && near(rr.totalSec, 208), J(rr.steps[1]));
    // ── 경로 비교: 신호 정보 없는 횡단보도는 최악 대기(주기 − 초록, 모르면 120초)로 ──
    check("최악 대기: 주기 150·초록 30 → 120초, 주기 100·초록 30 → 70초, 모르면 120초",
      C.worstWait({ cycle_sec: 150, green_sec: 30 }) === 120 && C.worstWait({ cycle_sec: 100, green_sec: 30 }) === 70 &&
      C.worstWait(null) === 120);
    check("정보 없음 경로: 화면 도착은 평균(208초), 비교용은 최악 대기 120초 → 280초",
      near(rr.arriveSod, H7 + 208) && near(rr.worstArriveSod, H7 + 280) && near(rr.compareSod, H7 + 280) &&
      near(rr.steps[1].wait, 48), J({ a: rr.arriveSod - H7, w: rr.worstArriveSod - H7 }));
    const mfMix = (id, dir) => C.makeSignalModel(id === 99 ? noTab : stable, id, dir, { dow: "mon" });
    const routeOk = (walk2) => ({ id: "OK", name: "정보 있는 경로", segments: [
      { type: "walk", label: "출발→횡단", distance_m: 100 },
      { type: "crosswalk", label: "횡단", crosswalk_id: 30, direction: "P", length_m: 10 },
      { type: "walk", label: "→교회", distance_m: walk2 }] });
    let rOk = CR(routeOk(140), stable, 1, H7, { marginSec: 5, modelFor: mfMix });
    let rNo = CR(routeNone, noTab, 1, H7, { marginSec: 5, modelFor: mfMix });
    check("정보 있는 경로는 비교 시각 = 도착 시각", rOk.ok && !rOk.unreliable && near(rOk.compareSod, rOk.arriveSod) &&
      near(rOk.arriveSod, H7 + 250), J({ a: rOk.arriveSod - H7 }));
    let sorted = C.sortResults([rNo, rOk]);
    check("비교: 평균으로는 정보 없음 경로(208초)가 빠르지만 최악(280초)이면 정보 있는 경로(250초)를 추천",
      sorted[0].route.id === "OK" && rNo.arriveSod < rOk.arriveSod, sorted.map((r) => r.route.id).join());
    rOk = CR(routeOk(190), stable, 1, H7, { marginSec: 5, modelFor: mfMix });   // 300초
    sorted = C.sortResults([rOk, rNo]);
    check("비교: 최악 대기로도(280초) 가장 빠르면 정보 없음 경로를 추천 (unreliable 표시 유지)",
      sorted[0].route.id === "N" && sorted[0].unreliable, sorted.map((r) => r.route.id).join());
    const mfAct = (id, dir) => C.makeSignalModel(stable, id, dir, { dow: "mon" });
    const routeAct = { id: "Q", name: "감응식 경로", segments: [
      { type: "walk", label: "출발→횡단", distance_m: 100 },
      { type: "crosswalk", label: "횡단", crosswalk_id: 31, direction: "Q", length_m: 10 },
      { type: "walk", label: "→교회", distance_m: 50 }] };
    const rAct = CR(routeAct, stable, 1, H7, { marginSec: 5, modelFor: mfAct });
    check("감응식(신호표 구간 주기 100·초록 30): 최악 대기 70초 → 비교 230초, 화면은 평균 24.5초 → 184.5초",
      rAct.unreliable && near(rAct.worstArriveSod, H7 + 230) && near(rAct.arriveSod, H7 + 184.5),
      J({ a: rAct.arriveSod - H7, w: rAct.worstArriveSod - H7 }));

    let gB = C.speedGuidance({ model: mfNone(99, "Q"), nowSod: H7, distance_m: 50, length_m: 10,
      normalMps: 1, fastMps: 1.5, marginSec: 5 });
    check("정보 없음: 빨리/천천히 안내 안 함 → '신호 정보 없음 – 신호 보고 건너세요'",
      gB.kind === "noinfo" && gB.text === "신호 정보 없음 – 신호 보고 건너세요" && gB.tone === "gray", J(gB));
    gB = C.speedGuidance({ model: C.makeSignalModel(stable, 30, "P", { dow: "mon" }),
      nowSod: 8 * 3600 + 3590, distance_m: 100, length_m: 5, normalMps: 1, fastMps: 1.5, marginSec: 5 });
    check("정보 없음: 도착 시점(09:01)이 기록 없는 시간대면 안내 안 함", gB.kind === "noinfo", J(gB));
    gB = C.speedGuidance({ model: C.makeSignalModel(stable, 30, "P", { dow: "mon" }),
      nowSod: H7 + 10, distance_m: 5, length_m: 5, normalMps: 1, fastMps: 1.5, marginSec: 5 });
    check("기록 있는 시간대는 안내함 (그대로 가세요)", gB.kind === "keep", J(gB));

    // ════════════════ C. 실시간 기준점으로 이어서 계산 ════════════════
    const T0 = Date.UTC(2026, 10, 29, 22, 0, 0);        // 2026-11-30(월) 07:00:00 KST
    const S0 = 7 * 3600;
    const sodOf = (ms) => S0 + (ms - T0) / 1000;
    const base100 = { cycle_sec: 100, green_sec: 30 };
    const red = (tSec, rem) => ({ t: T0 + tSec * 1000, state: "red", remaining: rem });
    const grn = (tSec, rem) => ({ t: T0 + tSec * 1000, state: "green", remaining: rem });

    check("관측 → 사건: 빨간불 10초 남음 = 10초 뒤 초록 시작, 초록 5초 남음 = 5초 뒤 초록 끝",
      J(C.obsEvent(red(0, 10))) === J({ kind: "start", at: T0 + 10000 }) && C.obsEvent(grn(0, 5)).kind === "end");
    check("0.7초 보정: 사건 시각 = 관측 + 남은 초 + 0.7초 (초록 시작·끝 모두)",
      C.obsEvent(red(0, 10), 0.7).at === T0 + 10700 && C.obsEvent(grn(0, 5), 0.7).at === T0 + 5700);
    check("config: SIGNAL_BIAS_SEC = 0.7", CFG.SIGNAL_BIAS_SEC === 0.7);
    const tkB = C.updateTrack(null, red(0, 10), base100, { biasSec: 0.7 });
    check("0.7초 보정: 기준점(초록 시작) = 10.7초", tkB.anchor.ref === T0 + 10700, J(tkB.anchor));
    const tkB2 = C.updateTrack(tkB, grn(15, 20), base100, { biasSec: 0.7 });
    check("0.7초 보정: 초록 끝도 +0.7 → 초록 시간 = 35.7 − 10.7 = 25초", tkB2.greenMeasured && near(tkB2.anchor.green, 25), J(tkB2.anchor));
    let tk = C.updateTrack(null, red(0, 10), base100);
    check("기준점 만들기: 첫 관측 → created, 기준 = 다음 초록 시작",
      tk.lastResult === "created" && tk.anchor.ref === T0 + 10000 && tk.anchor.cycle === 100 && tk.streak === 0, J(tk.anchor));
    const same = C.updateTrack(tk, red(0, 10), base100);
    check("같은 관측(같은 시각)이 또 오면 무시 (검증 수 안 늘어남)", same.streak === 0 && same.lastResult === "created");
    tk = C.updateTrack(tk, red(60, 51), base100);       // 다음 초록 111초: 기준(10 + 100) 과 1초 차이
    check("검증: 1초 차이 → 기준점 유지, 연속 1", tk.lastResult === "kept" && near(tk.lastDiffSec, 1) && tk.streak === 1 && tk.anchor.ref === T0 + 10000, J({ r: tk.lastResult, d: tk.lastDiffSec }));
    check("주기 계산: 초록 시작을 두 번 봄 → 실제 주기 101초", tk.cycleMeasured && near(tk.anchor.cycle, 101), J(tk.anchor));
    tk = C.updateTrack(tk, grn(115, 29), base100);      // 초록 끝 144초 → 초록 33초 (111~144)
    check("초록 시간 계산: 시작 111초 ~ 끝 144초 → 33초, 연속 2", tk.greenMeasured && near(tk.anchor.green, 33) && tk.streak === 2, J(tk.anchor));
    tk = C.updateTrack(tk, red(160, 52), base100);      // 다음 초록 212 = 10 + 101×2
    check("검증 3번 연속 맞음", tk.lastResult === "kept" && tk.streak === 3, J({ r: tk.lastResult, d: tk.lastDiffSec, s: tk.streak }));
    check("확인 간격: 3번 연속 맞으면 60초, 아니면 10초",
      C.pollIntervalFor([tk.streak]) === 60000 && C.pollIntervalFor([3, 2]) === 10000 && C.pollIntervalFor([]) === 10000 &&
      C.pollIntervalFor([5, 4, 3, 3]) === 60000);
    const tkKeep = C.updateTrack(tk, red(250, 64), base100);  // 다음 초록 314: 기준 313 과 1초 → 유지
    check("검증: 2초 이내(1초) → 유지", tkKeep.lastResult === "kept" && tkKeep.streak === 4);
    const tkEdge = C.updateTrack(tk, red(250, 65), base100);  // 315: 2초 차이 → 유지(경계)
    check("검증: 정확히 2초 → 유지", tkEdge.lastResult === "kept", J(tkEdge.lastDiffSec));
    const tkReset = C.updateTrack(tk, red(250, 68), base100); // 318: 5초 차이 → 버리고 새로
    check("검증: 2초 넘음(5초) → 기준점 버리고 새로, 연속 0, 다시 10초 간격",
      tkReset.lastResult === "reset" && tkReset.streak === 0 && tkReset.anchor.ref === T0 + 318000 &&
      tkReset.starts.length === 1 && C.pollIntervalFor([tkReset.streak]) === 10000, J({ r: tkReset.lastResult, a: tkReset.anchor }));

    // 이어서 계산 (chain)
    let ch = C.chainFromTrack(tk, T0 + 165000, sodOf(T0 + 165000), { freshSec: 20 });
    check("이어서 계산: 마지막 관측 5초 전 → 실시간", ch && ch.fresh && near(ch.ageSec, 5), J(ch));
    let chm = C.makeSignalModel(stable, 30, "P", { dow: "mon", chain: ch });
    st1 = chm.stateAt(sodOf(T0 + 165000));            // 212초 초록 시작까지 47초
    check("실시간 모델: 다음 초록까지 47초", st1.source === "live" && !st1.isGreen && near(st1.nextGreenStart - sodOf(T0 + 165000), 47), J(st1));
    const later = T0 + (160 + 300) * 1000;            // 마지막 확인 5분 뒤 (실시간 끊김)
    ch = C.chainFromTrack(tk, later, sodOf(later), { freshSec: 20 });
    chm = C.makeSignalModel(stable, 30, "P", { dow: "mon", chain: ch });
    st1 = chm.stateAt(sodOf(later));                  // 460초: 초록 시작 414(=10+101×4), 33초 → 447 끝 → 빨간불, 다음 515
    check("끊긴 뒤 이어서 계산(5분 전 기준): 기준 + 주기 × n", st1.source === "chain" && near(st1.baseAgeSec, 300) &&
      !st1.isGreen && near(st1.nextGreenStart - sodOf(later), 55), J(st1));
    ch = C.chainFromTrack(tk, T0 + (160 + 3601) * 1000, sodOf(T0 + (160 + 3601) * 1000), { freshSec: 20 });
    check("이어서 계산: 60분 넘으면 끝", ch === null);
    const tkAt7 = C.updateTrack(null, { t: T0 + 3000 * 1000, state: "red", remaining: 10 }, base100); // 07:50
    ch = C.chainFromTrack(tkAt7, T0 + 3005 * 1000, sodOf(T0 + 3005 * 1000), { table: stable, id: 30, dir: "P", dayType: "weekday", freshSec: 20 });
    check("이어서 계산: 지금 구간의 끝(to_sec 08:00)에서 끊음", ch && near(ch.untilSod, H8), J(ch && ch.untilSod));
    ch = C.chainFromTrack(tkAt7, T0 + 3700 * 1000, sodOf(T0 + 3700 * 1000), { table: stable, id: 30, dir: "P", dayType: "weekday", freshSec: 20 });
    check("이어서 계산: 구간 끝(08:00)이 지나면 끝 (08:01:40 → 없음)", ch === null);
    const tkAt8 = C.updateTrack(null, { t: T0 + 3700 * 1000, state: "red", remaining: 10 }, base100);  // 08:01:40
    ch = C.chainFromTrack(tkAt8, T0 + 3705 * 1000, sodOf(T0 + 3705 * 1000), { table: stable, id: 30, dir: "P", dayType: "weekday", freshSec: 20 });
    check("이어서 계산: 08:00–09:00 구간에서 잡은 기준점은 09:00 에서 끊음 (정시 단위 아님, 구간 단위)", ch && near(ch.untilSod, 9 * 3600), J(ch && ch.untilSod));
    const tkGap = C.updateTrack(null, { t: T0 + 8000 * 1000, state: "red", remaining: 10 }, base100);  // 09:13:20 (구간 밖)
    ch = C.chainFromTrack(tkGap, T0 + 8005 * 1000, sodOf(T0 + 8005 * 1000), { table: stable, id: 30, dir: "P", dayType: "weekday", freshSec: 20 });
    check("이어서 계산: 구간 밖에서 잡은 기준점은 다음 구간 시작(10:00)에서 끊음", ch && near(ch.untilSod, 10 * 3600), J(ch && ch.untilSod));
    check("구간 끝 찾기: 07:30 → 08:00, 09:30 → 10:00, 11:30 → 없음",
      C.segmentEndAfter(stable, 30, "P", "weekday", H7 + 1800) === H8 &&
      C.segmentEndAfter(stable, 30, "P", "weekday", 9.5 * 3600) === 10 * 3600 &&
      C.segmentEndAfter(stable, 30, "P", "weekday", 11.5 * 3600) === null);

    // 감응식 = 신호표 actuated 방향(31 Q): 실시간만, 이어서 계산 안 함
    let tkq = C.updateTrack(null, red(0, 10), base100, { biasSec: 0.7 });
    tkq = C.updateTrack(tkq, red(60, 50.3), base100, { biasSec: 0.7 });   // 정상 주기로 보이는 기준점이 있어도
    const ctxQ = { table: stable, id: 31, dir: "Q", dayType: "weekday", freshSec: 20, liveOnly: true,
      hint: C.scheduleHint(stable, 31, "Q", "weekday", S0) };
    ch = C.chainFromTrack(tkq, T0 + 65000, sodOf(T0 + 65000), ctxQ);
    let qm = C.makeSignalModel(stable, 31, "Q", { dow: "mon", chain: ch });
    st1 = qm.stateAt(sodOf(T0 + 65000));
    check("actuated: 실시간(5초 전)이면 실시간으로 표시, 0.7초 보정 (다음 초록 111초 → 46초 뒤)",
      st1.source === "live" && st1.reliable && !st1.isGreen && near(st1.nextGreenStart - sodOf(T0 + 65000), 46), J(st1));
    ch = C.chainFromTrack(tkq, T0 + 90000, sodOf(T0 + 90000), ctxQ);
    qm = C.makeSignalModel(stable, 31, "Q", { dow: "mon", chain: ch });
    check("actuated: 실시간이 20초 넘게 없으면 이어서 계산도 안 함 → 정보 없음",
      ch === null && qm.stateAt(sodOf(T0 + 90000)).source === "none");
    const tkg = C.updateTrack(null, grn(0, 12), base100, { biasSec: 0.7 });
    ch = C.chainFromTrack(tkg, T0 + 2000, sodOf(T0 + 2000), ctxQ);
    qm = C.makeSignalModel(stable, 31, "Q", { dow: "mon", chain: ch });
    st1 = qm.stateAt(sodOf(T0 + 2000));
    check("actuated: 초록 관측(12초 남음) → 초록 10.7초 남음, 초록 끝 뒤에는 정보 없음",
      st1.source === "live" && st1.isGreen && near(st1.remaining, 10.7) && qm.stateAt(sodOf(T0 + 13000)).source === "none", J(st1));
    check("주기 추정: 놓친 주기(200초 간격)는 힌트 주기로 나눠 맞춤",
      near(C.estimateCycle([0, 200000, 300000], 100).cycle, 100) && C.estimateCycle([0, 200000, 300000], 100).measured);

    // ════════════════ 실제 signal_table.json (18일치 v3, 빈 구간은 앞뒤 구간으로 채운 "추정") ════════════════
    if (!realTable) {
      skip("실제 signal_table.json 값 확인 — 파일을 못 읽음 (웹 서버로 열거나 Chrome --allow-file-access-from-files)");
    } else {
      const R = realTable;
      check("실제 신호표: version 3, 요일 종류 weekday/saturday/sunday",
        R.version === 3 && J(R.day_types.saturday) === J(["sat"]) && J(R.day_types.sunday) === J(["sun"]) &&
        R.day_types.weekday.length === 5);
      const wk = C.scheduleSegment(R, 1179, "ET", "weekday", H8);
      check("실제 값: 평일 08:00:00 1179 ET → 주기 160초, 박자(phase) 6.2", wk && wk.params.cycle_sec === 160 && near(wk.params.phase_sec, 6.2) && !wk.filled, J(wk));
      const wm = C.makeSignalModel(R, 1179, "ET", { dow: "mon" });
      const ws = wm.stateAt(H8);
      check("실제 값: 평일 08:00:00 1179 ET → 다음 초록 08:00:06.2 (관측 구간이라 추정 아님)",
        ws.source === "table" && !ws.isGreen && near(ws.nextGreenStart, H8 + 6.2, 1e-6) && !ws.estimate, J(ws));
      const su = C.scheduleSegment(R, 1179, "ET", "sunday", 14 * 3600);
      check("실제 값: 일요일 14:00:00 1179 ET → 주기 160초, 박자 97.5", su && su.params.cycle_sec === 160 && near(su.params.phase_sec, 97.5), J(su));
      const sm = C.makeSignalModel(R, 1179, "ET", { dow: "sun" });
      check("실제 값: 일요일 14:00 모델은 신호표 사용", sm.stateAt(14 * 3600).source === "table");
      const m915 = C.makeSignalModel(R, 915, "SW", { dow: "mon" });
      check("915 예측 사용: 915 SW 는 감응식 아님 → 평일 08:00 신호표 예측(숫자) 사용",
        !C.isActuatedDir(R, 915, "SW") && m915.stateAt(H8).source === "table" && m915.stateAt(H8).reliable, J(m915.stateAt(H8)));
      const r915 = CR(C.resolveRoutes(CFG).find((x) => x.id === "C"), R, 1.25, H8,
        { marginSec: 5, modelFor: (id, dir) => C.makeSignalModel(R, id, dir, { dow: "mon" }) });
      check("915 예측 사용: 경로 C 의 ⑤ 교회 북쪽이 '신호 정보 없음'이 아님 (평일 08:00 출발)",
        r915.ok && r915.steps.filter((x) => x.type === "crosswalk")[1].source === "table" && !r915.unreliable, J(r915.steps && r915.steps.map((x) => x.source)));
      check("실제 신호표: actuated 전부 false (1091 WT 포함)",
        R.crosswalks.every((c) => Object.values(c.directions).every((d) => d.actuated === false)));
      const m1091 = C.makeSignalModel(R, 1091, "WT", { dow: "mon" });
      check("1091 WT 평일 11:30 → 신호표 예측", m1091.stateAt(11.5 * 3600).source === "table" && m1091.stateAt(11.5 * 3600).reliable,
        J(m1091.stateAt(11.5 * 3600)));
      check("1091 WT 평일 09:00 → 정보 없음 (불규칙한 7:52~10:13 은 채우지 않음)", m1091.stateAt(9 * 3600).source === "none" &&
        C.scheduleSegment(R, 1091, "WT", "weekday", 9 * 3600) === null, J(m1091.stateAt(9 * 3600)));
      check("config: crosswalks 에 actuated 표시 없음", !Object.values(CFG.crosswalks).some((c) => c.actuated));
      check("①② 경로 사용: displayOnlySignals 없음, crosswalks 에 ① 3162 남쪽·② 1091 WT",
        !("displayOnlySignals" in CFG) && CFG.crosswalks.myeongdeokSouth.crosswalk_id === 3162 &&
        CFG.crosswalks.naebalsan.crosswalk_id === 1091 && CFG.crosswalks.naebalsan.direction === "WT");
      check("① 북쪽 횡단보도(3162 ET)는 지도·경로에서 뺌 (남쪽 WT 만)",
        typeof INTERSECTION_3162 !== "undefined" && INTERSECTION_3162.north === "ET" && INTERSECTION_3162.south === "WT" &&
        CFG.crosswalks.myeongdeokSouth.direction === INTERSECTION_3162.south &&
        !Object.values(CFG.crosswalks).some((c) => c.crosswalk_id === 3162 && c.direction === INTERSECTION_3162.north));
      // 실제 신호표로 6개 경로 계산 (평일 11:30 출발)
      const all6 = ALL(C.resolveRoutes(CFG), R, 1.25, 11.5 * 3600,
        { marginSec: 5, modelFor: (id, dir) => C.makeSignalModel(R, id, dir, { dow: "mon" }) });
      const rD = all6.find((r) => r.route.id === "D"), rE = all6.find((r) => r.route.id === "E");
      check("경로 D·E: 실제 신호표로 계산됨, 첫 횡단보도는 ②1091·①3162 신호표 예측",
        all6.length === 6 && rD.ok && rE.ok && rD.steps[1].crosswalkId === 1091 && rD.steps[1].source === "table" &&
        rE.steps[1].crosswalkId === 3162 && rE.steps[1].source === "table", J(all6.map((r) => r.route.id + ":" + r.ok)));
      const rD9 = CR(C.resolveRoutes(CFG).find((r) => r.id === "D"), R, 1.25, 9 * 3600 - 420,
        { marginSec: 5, modelFor: (id, dir) => C.makeSignalModel(R, id, dir, { dow: "mon" }) });
      check("경로 D 평일 09시 도착: ② 정보 없음 → '신호 정보 없는 횡단보도 포함'(최악 대기로 비교), 추정 아님",
        rD9.ok && rD9.unreliable && rD9.steps[1].source === "none" && rD9.worstArriveSod > rD9.arriveSod && !rD9.steps[1].estimate);
      check("실제 값: 평일 15:30 1179 ET → 18일치로 관측 구간이 생김 (추정 아님)",
        C.makeSignalModel(R, 1179, "ET", { dow: "mon" }).stateAt(15.5 * 3600).source === "table" &&
        !C.makeSignalModel(R, 1179, "ET", { dow: "mon" }).stateAt(15.5 * 3600).estimate);
      {
        // 발표 시간(화 15:00~15:30): 경로에 쓰는 모든 횡단보도가 관측 구간 (채운 구간 아님)
        const tue = Object.values(CFG.crosswalks).map((cw) => [cw, [15 * 3600, 15.25 * 3600, 15.5 * 3600 - 1].map((t) =>
          C.scheduleSegment(R, cw.crosswalk_id, cw.direction, "weekday", t))]);
        check("화요일 15:00~15:30: 경로의 모든 횡단보도가 신호표 관측 구간 (정보 없음·추정 없음)",
          tue.every(([, ss]) => ss.every((x) => x && !x.filled)), J(tue.map(([cw, ss]) => cw.short + ":" + ss.map((x) => (x ? x.filled || "관측" : "없음")).join("/"))));
        // 빈 구간 채움: 방향·요일마다 0~24시가 빈틈·겹침 없이 이어짐 (1091 WT 평일 07:53~10:13 불규칙만 비워 둠),
        // filled 는 same/split 만, 관측 구간은 days_seen ≥ 1
        let holes = 0, badFill = 0;
        for (const cw of R.crosswalks) for (const [dn, v] of Object.entries(cw.directions)) for (const ty of ["weekday", "saturday", "sunday"]) {
          let pos = 0;
          for (const x of (v.schedules[ty] || []).slice().sort((p, q) => p.from_sec - q.from_sec)) {
            const keepHole = cw.id === 1091 && dn === "WT" && ty === "weekday" && pos === 7 * 3600 + 53 * 60 && x.from_sec === 10 * 3600 + 13 * 60;
            if (x.from_sec !== pos && !keepHole) holes++;
            pos = x.to_sec;
            if (x.filled ? !["same", "split"].includes(x.filled) || x.days_seen !== 0 : !(x.days_seen >= 1)) badFill++;
          }
          if (pos !== 86400) holes++;
        }
        check("실제 신호표: 빈 구간은 앞뒤 구간으로 채움 → 방향·요일마다 0~24시 빈틈·겹침 없음(1091 평일 아침 불규칙만 정보 없음), filled = same/split",
          holes === 0 && badFill === 0 && R.days_used.weekday.length === 11 && R.days_used.saturday.length === 4 && R.days_used.sunday.length === 3,
          holes + " / " + badFill);
      }
      const tr8 = C.updateTrack(null, { t: Date.UTC(2026, 11, 1, 0, 50), state: "red", remaining: 5 },
        C.scheduleHint(R, 1179, "ET", "weekday", 9 * 3600 + 3000));  // 09:50 KST (화)
      const ch8 = C.chainFromTrack(tr8, Date.UTC(2026, 11, 1, 0, 50, 5), 9 * 3600 + 3005,
        { table: R, id: 1179, dir: "ET", dayType: "weekday", freshSec: 20 });
      check("실제 값: 평일 09:50 에 잡은 1179 ET 기준점 → 구간 끝 10:00 에서 끊음", !!ch8 &&
        near(ch8.untilSod, 10 * 3600), J(ch8 && ch8.untilSod));
      let bad = 0;
      for (const cw of R.crosswalks) for (const [d, v] of Object.entries(cw.directions)) for (const ty of ["weekday", "saturday", "sunday"]) {
        for (const x of v.schedules[ty] || []) {
          const s1 = C.scheduleSegment(R, cw.id, d, ty, x.from_sec);
          if (!s1 || !(s1.params.green_sec > 0) || s1.params.cycle_sec !== x.cycle_sec) bad++;
        }
      }
      check("실제 신호표: 모든 구간을 읽을 수 있고 초록 시간이 있음", bad === 0, bad);
      check("config 의 모든 횡단보도·방향이 신호표에 있음", Object.values(CFG.crosswalks).every((cw) =>
        !!C.scheduleDirection(R, cw.crosswalk_id, cw.direction)));
    }

    // ════════════════ 경로 선택 · 카드 (길찾기 앱 방식) ════════════════
    {
      const mk = (id, name, totalSec, arriveSod, extra) => Object.assign({ ok: true, route: { id, name },
        totalSec, arriveSod, compareSod: arriveSod, totalWait: 72, unreliable: false,
        steps: [{ type: "walk" }, { type: "crosswalk", short: "④ 서쪽 옆길" }, { type: "walk" }, { type: "crosswalk", short: "⑤ 교회 북쪽" }] }, extra || {});
      const rA = mk("A", "경로 A", 18 * 60, H7 + 18 * 60);
      const rB2 = mk("B-2", "경로 B-2", 17 * 60 + 10, H7 + 1030);
      const rC = mk("C", "경로 C", 16 * 60 - 20, H7 + 940, { unreliable: true, compareSod: H7 + 1000 });
      const rBad = { ok: false, route: { id: "B-1", name: "경로 B-1" }, error: "x" };
      const rInv = { ok: false, invalid: true, route: { id: "X", name: "경로 X" } };
      const sumC = C.routeSummary(rC, true), sumB = C.routeSummary(rB2, false);
      check("말풍선: 추천 = \"추천 16분\", 나머지 = \"경로 B-2 17분\"", sumC.bubble === "추천 16분" && sumB.bubble === "경로 B-2 17분", J([sumC.bubble, sumB.bubble]));
      check("카드: 큰 글씨 걸리는 시간·도착 시각·횡단보도 수·신호 대기", sumB.minutesText === "17분" && sumB.arriveText === "07:18 도착" &&
        sumB.crosswalks === 2 && sumB.waitText === "신호 대기 1분 12초" && !sumB.noinfo, J(sumB));
      check("카드: 신호 정보 없는 횡단보도가 있으면 태그 + 도착 '약'", sumC.noinfo && sumC.arriveText === "약 07:16 도착");
      check("카드 한 줄: '07:18 도착 · 신호 횡단보도 2 · 대기 1분 12초'", sumB.metaText === "07:18 도착 · 신호 횡단보도 2 · 대기 1분 12초" &&
        sumC.metaText.startsWith("약 07:16 도착 · "), sumB.metaText);
      const textOf = (o) => Object.values(o).filter((v) => typeof v === "string").join(" ");
      check("글 설명 없음: 카드·말풍선에 경로 설명(→, 순서, 횡단보도 이름)이 없음",
        [sumC, sumB].every((o) => !/→|순서|건너세요|옆길|교회 북쪽|강서로/.test(textOf(o))), textOf(sumC) + " / " + textOf(sumB));
      const order = C.cardOrder([rA, rB2, rC, rBad, rInv], "B-2");
      check("카드 순서: 추천(B-2)이 맨 앞, 나머지는 빠른 순, 계산 실패는 뒤, 쓸 수 없는 경로는 뺌",
        order.map((r) => r.route.id).join(",") === "B-2,C,A,B-1", order.map((r) => r.route.id).join(","));
      check("경로 선택: 고른 게 없으면 추천 경로", C.chooseSelected([rA, rB2, rC], "C", null) === "C");
      check("경로 선택: 카드·선·말풍선으로 고른 경로(A)", C.chooseSelected([rA, rB2, rC], "C", "A") === "A");
      check("경로 선택: 고른 경로가 계산 실패/사라지면 추천으로", C.chooseSelected([rA, rBad, rC], "C", "B-1") === "C" &&
        C.chooseSelected([rA, rC], "C", "Z") === "C" && C.chooseSelected([], null, "A") === null);
      // 지도 선: GPS 위치
      const path = [[37.5495, 126.83625], [37.5480, 126.83625], [37.5480, 126.83647]];
      let g1 = C.pathFromPosition(path, null);
      check("지도 선: GPS 없음 → 경로 전체 실선, 점선 없음", g1.solid.length === 3 && g1.dashed === null);
      g1 = C.pathFromPosition(path, { lat: 37.5510, lon: 126.8350 });
      check("지도 선: GPS 가 경로에서 멀면 현재 위치 → 첫 지점 점선",
        g1.dashed && g1.dashed[0][0] === 37.5510 && g1.dashed[1] === path[0] && g1.solid.length === 3, J(g1));
      g1 = C.pathFromPosition(path, { lat: 37.5487, lon: 126.83627 });
      check("지도 선: 경로 위(30m 안)면 지금 위치부터 실선, 지나온 부분은 안 그림",
        g1.dashed === null && g1.solid.length === 3 && near(g1.solid[0][0], 37.5487, 1e-6) && near(g1.solid[0][1], 126.83625, 1e-9), J(g1));
    }
    // ── GPS 1.5km 규칙 (집 출발 기준) ──
    {
      const path = [[37.54949, 126.83625], [37.5459, 126.8365]];
      const dLat = (m) => m / 111320;
      check("GPS 1.5km: 첫 지점에서 1.4km → GPS 거리 사용", C.gpsNearRoute(path, { lat: 37.54949 + dLat(1400), lon: 126.83625 }, 1500));
      check("GPS 1.5km: 1.6km → GPS 안 씀(config 거리), GPS 없음 → 안 씀",
        !C.gpsNearRoute(path, { lat: 37.54949 + dLat(1600), lon: 126.83625 }, 1500) && !C.gpsNearRoute(path, null, 1500));
      // 안내시작: GPS 가 집과 교회 "사이"일 때만 (집 200m 안, 또는 어떤 경로든 전체 선 150m 안), 정확도 100m 이내
      const t0 = 1e12, home0 = { lat: 37.5562, lon: 126.8418 };
      const full = [[home0.lat, home0.lon]].concat(path);                       // 집 → (직선) → 경로 → 교회
      const gs = (pos) => C.guideStartCheck(pos, t0, home0, [full], { accM: 100, staleMs: 30000, homeRadiusM: 200, corridorM: 150 });
      const dLonM = (m) => m / (111320 * Math.cos(37.55 * Math.PI / 180));
      const midLine = [(37.54949 + 37.5459) / 2, (126.83625 + 126.8365) / 2];
      check("선까지 거리: 선 위 0m, 옆으로 100m → 약 100m, 선이 없으면 Infinity",
        near(C.distToLineM({ lat: midLine[0], lon: midLine[1] }, path), 0, 0.5) &&
        Math.abs(C.distToLineM({ lat: 37.548, lon: 126.83625 - dLonM(100) }, [[37.5495, 126.83625], [37.546, 126.83625]]) - 100) < 1 &&
        C.distToLineM({ lat: 37.5, lon: 126.8 }, []) === Infinity);
      check("안내시작 '사이': 집 150m(정확도 80m) → 됨, 경로 선 옆 120m → 됨",
        gs({ lat: home0.lat + dLat(150), lon: home0.lon, acc: 80, t: t0 }).ok &&
        gs({ lat: 37.548, lon: 126.83625 - dLonM(120), acc: 10, t: t0 }).ok);
      const out3 = gs({ lat: 37.548, lon: 126.83625 - dLonM(3000), acc: 10, t: t0 });
      check("안내시작 '사이' 아님: 경로에서 3km → 'outside' + 거리", !out3.ok && out3.reason === "outside" && Math.abs(out3.distM - 3000) < 30, J(out3));
      check("안내시작: GPS 없음 'none', 정확도 120m 'accuracy', 31초 전 'stale' → 시작 안 함",
        gs(null).reason === "none" && gs({ lat: home0.lat, lon: home0.lon, acc: 120, t: t0 }).reason === "accuracy" &&
        gs({ lat: home0.lat, lon: home0.lon, acc: 10, t: t0 - 31000 }).reason === "stale" &&
        !gs(null).ok && CFG.GUIDE_HOME_RADIUS_M === 200 && CFG.GUIDE_CORRIDOR_M === 150 && CFG.GPS_GUIDE_ACCURACY_M === 100);
      const rt = { id: "H", name: "경로 H", path, segments: [
        { type: "walk", label: "출발", distance_m: 600 }, { type: "crosswalk", key: "k", crosswalk_id: 1, direction: "X", length_m: 10, lat: 37.54949, lon: 126.8363 },
        { type: "walk", label: "→교회", distance_m: 100 }] };
      const far = { lat: 37.54949 + dLat(1600), lon: 126.83625 };
      const remFar = C.remainingRoute(rt, [], C.gpsNearRoute(rt.path, far, 1500) ? far : null, { lat: 37.5459, lon: 126.8365 });
      check("GPS 1.5km 넘음 → config 거리(600m) 그대로", remFar.route.segments[0].distance_m === 600 && !remFar.route.segments[0].fromGps);
      const nearPos = { lat: 37.54949 + dLat(200), lon: 126.83625 };
      const remNear = C.remainingRoute(rt, [], C.gpsNearRoute(rt.path, nearPos, 1500) ? nearPos : null, { lat: 37.5459, lon: 126.8365 }, 1.2);
      check("GPS 1.5km 이내 → GPS 직선거리 × 1.2", remNear.route.segments[0].fromGps && near(remNear.route.segments[0].distance_m, 240, 3),
        remNear.route.segments[0].distance_m);
      const sumH = C.routeSummary({ ok: true, route: { id: "H", name: "경로 H" }, totalSec: 600, arriveSod: H7 + 600, totalWait: 0,
        steps: [], homeBased: true }, false);
      check("카드: config 거리로 계산하면 '집 출발 기준' 표시 값", sumH.homeBased === true);
      const g2 = C.pathFromPosition(path, null);
      check("GPS 1.5km 넘음 → 점선 안 그림 (위치를 넘기지 않음)", g2.dashed === null);
    }
    // ── 말풍선 겹침 방지 ──
    {
      const items = [0, 1, 2, 3, 4, 5].map((i) => ({ id: "R" + i, x: 200, y: 300 + i * 6, w: 90 + i * 4, h: i === 0 ? 32 : 24, side: "e" }));
      const obstacles = [{ left: 208, top: 280, w: 56, h: 44 }];
      const pos = C.placeBubbles(items, obstacles);
      const rects = items.map((it) => ({ left: pos[it.id].left, top: pos[it.id].top, w: it.w, h: it.h }));
      let overlap = 0;
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) if (C.rectsOverlap(rects[i], rects[j])) overlap++;
        if (C.rectsOverlap(rects[i], obstacles[0])) overlap++;
      }
      check("말풍선 6개가 거의 한 점에 모여도 서로·신호 표시와 겹치지 않음", overlap === 0, J(rects));
      const p1 = C.placeBubbles([{ id: "a", x: 100, y: 100, w: 80, h: 24, side: "w" }], []);
      check("말풍선: 자리가 있으면 원하는 쪽(w)에 둠", p1.a.side === "w" && p1.a.left === 100 - 8 - 80);
      check("말풍선: 앞의 것(선택한 경로)이 원하는 자리를 먼저 가짐", pos.R0.side === "w" || pos.R0.side === "e");
    }

    if (sources && sources.app && sources.index) {
      const a = sources.app, h = sources.index;
      check("글 설명 없음: 화면 코드가 '순서로 건너세요' 문장·단계별 목록을 쓰지 않음",
        !/orderSentence\(|orderCompareSentence\(|class="steps"|stepItem|순서로 건너세요/.test(a) &&
        !/rc-order|order-compare|다른 경로와 세부 시간|id="routes"/.test(h));
      check("지운 기능: 시간 단위 신호표(v1)·관측 감응식 판단·내 기록·순서 문장 함수 없음",
        ["getSignalParams", "liveAdjustedParams", "findCrossing", "historyParams", "recordHistory", "buildHistoryExport",
          "historyEntryFromTrack", "orderSentence", "compareOrders", "orderCompareSentence"].every((f) => !(f in C)) &&
        !/signalHistory|btn-export-history|history-count/.test(a + h));
      check("화면: 지도 전체 + 동그란 버튼(설정·현재 위치·경로 보기) + 가로 카드 + 버튼 줄(경로 보기·안내시작)",
        /id="btn-locate"/.test(h) && /id="btn-settings"/.test(h) && /id="btn-fit"/.test(h) && /id="cards"/.test(h) &&
        /id="btn-route-view"[^>]*>경로 보기</.test(h) && />안내시작</.test(h) && /id="guide-panel"/.test(h) && />안내 종료</.test(h));
      const fabs = h.match(/<button id="btn-(settings|locate|fit)"[\s\S]*?<\/button>/g) || [];
      check("디자인: 오른쪽 버튼 아이콘은 인라인 SVG (진한 회색 #4E5968, 선 굵기 2)",
        fabs.length === 3 && fabs.every((b) => /<svg[^>]*stroke="#4E5968"[^>]*stroke-width="2"/.test(b)));
      check("디자인: 지도 타일 CARTO Voyager(키 붙임) + 출처 OpenStreetMap·CARTO, 키가 없으면 OSM 기본 타일",
        a.includes("basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=") && /OpenStreetMap[\s\S]{0,80}CARTO/.test(a) &&
        a.includes("CFG.CARTO_BASEMAP_KEY") && a.includes("tile.openstreetmap.org") && typeof CFG.CARTO_BASEMAP_KEY === "string");
      check("디자인: Pretendard 글꼴 (없으면 시스템 기본)",
        h.includes("cdn.jsdelivr.net/gh/orioncactus/pretendard/dist/web/static/pretendard.css"));
      check("디자인: 도착 핀(빨간 물방울 + 흰 글씨 '도착'), 걷는 사람 아이콘, 진행 방향 화살표",
        /ICON_PIN[\s\S]{0,400}#F04452[\s\S]{0,300}도착/.test(a) && a.includes("ICON_WALKER") && a.includes("drawArrows"));
      check("디자인: 신호 알약 글자 = '23초' / 정보 없음 '–' / 시간 모름 '?' ('실시간' 글자 없음, 작게 '예상'(상태만 맞춘 신호표 값)·'추정'(채운 구간))",
        a.includes("const pillText = (s) => (s.noinfo ? \"\u2013\" : s.unknown ? \"?\" : `${s.sec}초`);") &&
        a.includes('const pillNote = (s) => (s.estimated ? "예상" : s.guessed ? "추정" : "");') && a.includes("guessed: !!st.estimate") &&
        a.includes('<small class="est">${pillNote(s)}</small>'));
      check("카드: 신호표의 채운(추정) 구간으로 계산한 횡단보도가 있으면 '추정 포함' 태그",
        a.includes(`(s.estimate ? '<span class="tag">추정 포함</span>' : "")`));
      const css = sources.files && sources.files["style.css"];
      if (css) {
        const allowed = new Set(["#1e6fff", "#111", "#8a8f98", "#e5e8eb", "#00a84f", "#f04452", "#fff", "#4e5968"]);
        const used = [...new Set((css.match(/#[0-9a-fA-F]{3,6}\b/g) || []).map((x) => x.toLowerCase()))];
        check("디자인: 색은 파랑·진한 글씨·회색 글씨·구분선 + 신호 초록·빨강 (+ 흰 배경, 아이콘 회색)만",
          used.every((c) => allowed.has(c)), used.join(","));
        check("디자인: 모서리 카드 16px, 버튼 12px, 말풍선 8px, 그림자 0 2px 8px rgba(0,0,0,.12)",
          /\.rcard \{[\s\S]*?border-radius: 16px/.test(css) && /\.btn-row \.btn \{[^}]*border-radius: 12px/.test(css) &&
          /\.bub \{[\s\S]*?border-radius: 8px/.test(css) && css.includes("0 2px 8px rgba(0, 0, 0, .12)"));
      }
    }

    // ════════════════ 출발하기 · 추천 · 집 위치 · 걸은 길 · 음성 · 도착 (v2 화면 흐름) ════════════════
    {
      const seg = (d1, d2) => ({ segments: [{ type: "walk", distance_m: d1 }, { type: "crosswalk", length_m: 20 }, { type: "walk", distance_m: d2 }] });
      const R = (id, cmp, unreliable, d1) => ({ ok: true, route: Object.assign({ id, name: "경로 " + id }, seg(d1 || 500, 100)),
        arriveSod: cmp - (unreliable ? 30 : 0), compareSod: cmp, unreliable: !!unreliable, steps: [] });
      check("걷는 거리: 걷기 + 횡단보도 길이", C.routeDistanceM(seg(500, 100)) === 620);
      let d = C.pickDeparture([R("A", H7 + 900), R("B", H7 + 880), R("C", H7 + 950), { ok: false, route: { id: "X" } }]);
      check("출발하기 추천: 비교 시각이 가장 빠른 경로 (붙잡아 두기 없음)", d.best.route.id === "B" && !d.allNoinfo, d.best && d.best.route.id);
      d = C.pickDeparture([R("A", H7 + 900, true), R("B", H7 + 900, false, 700)]);
      check("출발하기 추천: 같으면 신호 정보가 다 있는 경로 먼저", d.best.route.id === "B");
      d = C.pickDeparture([R("A", H7 + 900, false, 700), R("B", H7 + 900, false, 520)]);
      check("출발하기 추천: 같고 둘 다 정보 있으면 걷는 거리가 짧은 경로", d.best.route.id === "B");
      d = C.pickDeparture([R("A", H7 + 800, true, 700), R("B", H7 + 900, true, 450), R("C", H7 + 850, true, 600)]);
      check("출발하기 추천: 모두 '정보 없음 포함'이면 allNoinfo + 걷는 거리가 가장 짧은 경로", d.allNoinfo && d.best.route.id === "B");
      check("출발하기 추천: 쓸 수 있는 경로 없음 → null", C.pickDeparture([]).best === null);
      // 실제 config 경로로: 결과의 추천 = sortResults 맨 앞(비교 시각 최소)
      const rts = C.resolveRoutes(CFG);
      const fixed = v3(Object.fromEntries([...new Set(Object.values(CFG.crosswalks).map((c) => c.crosswalk_id))].map((id) =>
        [id, Object.fromEntries(Object.values(CFG.crosswalks).filter((c) => c.crosswalk_id === id).map((c, i) => [c.direction, { all: P(120, 30, (id * 7 + i * 31) % 120) }]))])));
      const res = rts.map((rt) => CR(rt, fixed, 1.25, H8, { marginSec: 5 }));
      const pd = C.pickDeparture(res);
      check("추천 = 비교 시각 가장 빠른 경로 (실제 경로 6개)", pd.best && res.filter((r) => r.ok).every((r) => C.compareSodOf(r) >= C.compareSodOf(pd.best) - 1),
        res.map((r) => r.route.id + ":" + Math.round(C.compareSodOf(r))).join(" "));

      // 집 위치 (좌표만)
      check("집 위치: 좌표만 남김 (소수 6자리, 주소 등 다른 값 버림)",
        J(C.cleanHome({ lat: "37.55621349", lon: 126.8418771, address: "x" })) === J({ lat: 37.556213, lon: 126.841877 }));
      check("집 위치: 잘못된 값·국외 좌표 → null", C.cleanHome(null) === null && C.cleanHome({ lat: "a", lon: 1 }) === null &&
        C.cleanHome({ lat: 0, lon: 0 }) === null);
      const path = [[37.5495, 126.8362], [37.5470, 126.8364]];
      const home = { lat: 37.5600, lon: 126.8450 };
      const o1 = C.dashOrigin(home, { lat: 37.5500, lon: 126.8365 }, path, 1500);
      const o2 = C.dashOrigin(home, { lat: 37.5800, lon: 126.8365 }, path, 1500);
      check("점선 시작: GPS 가 1.5km 안이면 GPS, 아니면 집, 둘 다 없으면 없음",
        o1.from === "gps" && o2.from === "home" && o2.lat === home.lat && C.dashOrigin(null, null, path, 1500) === null);

      check("점선 시작: GPS 가 집 100m 안이면 집으로 봄 (골목길 선 사용)",
        C.dashOrigin(home, { lat: home.lat + 0.0005, lon: home.lon }, path, 3000).from === "home" &&
        C.dashOrigin(home, { lat: home.lat - 0.002, lon: home.lon }, path, 3000).from === "gps");

      // 집 → 시작점 골목길 (OSRM)
      check("골목길: OSRM 도보 주소는 좌표만 (집 lon,lat;시작 lon,lat)", C.osrmFootUrl({ lat: 37.5562, lon: 126.8418 }, [37.54949, 126.83625]) ===
        "https://routing.openstreetmap.de/routed-foot/route/v1/foot/126.841800,37.556200;126.836250,37.549490?overview=full&geometries=geojson");
      const ob = { code: "Ok", routes: [{ geometry: { type: "LineString", coordinates: [[126.8418, 37.5562], [126.84, 37.553], [126.8363, 37.5495]] } }] };
      check("골목길: 응답 [lon, lat] → [lat, lon]", J(C.parseOsrmLine(ob)) === J([[37.5562, 126.8418], [37.553, 126.84], [37.5495, 126.8363]]));
      check("골목길: 실패·이상한 응답 → null (직선 점선)", C.parseOsrmLine({ code: "NoRoute" }) === null && C.parseOsrmLine(null) === null &&
        C.parseOsrmLine({ code: "Ok", routes: [{ geometry: { coordinates: [[1, 2]] } }] }) === null);
      // 골목길 저장: 시작점 이름별 { at: 받을 때 시작점 좌표, line } — POINTS 를 고쳐 좌표가 바뀌면 다시 받음
      const starts = [{ name: "③W", at: [37.54949, 126.83615] }, { name: "③W", at: [37.54949, 126.83615] }, { name: "②W", at: [37.5508, 126.8362] }];
      const h0 = { lat: 37.5562, lon: 126.8418 };
      const st0 = { home: h0, legs: { "③W": { at: [37.54949, 126.83615], line: [[1, 2], [3, 4]] } } };
      const names = (list) => list.map((x) => x.name + ":" + x.why).join(",");
      check("골목길: 같은 집이면 아직 없는 시작점만('new'), 집이 바뀌면 전부, 같은 시작점은 한 번",
        names(C.legsToFetch(st0, h0, starts)) === "②W:new" && C.legsToFetch(st0, { lat: 37.56, lon: 126.84 }, starts).length === 2 &&
        C.legsToFetch(st0, null, starts).length === 0);
      const moved = { home: h0, legs: { "③W": { at: [37.54949, 126.83625], line: [[1, 2], [3, 4]] }, "②W": { at: [37.5508, 126.8362], line: [[1, 2]] } } };
      check("골목길: 시작점 좌표가 바뀌면(POINTS 수정) 'moved' → 다시 받음", names(C.legsToFetch(moved, h0, starts)) === "③W:moved");
      check("골목길: 예전 저장(좌표 키 \"37.549490,126.836250\")은 이름으로 못 찾음 → 'new' 로 다시 받음",
        names(C.legsToFetch({ home: h0, legs: { "37.549490,126.836250": [[1, 2]] } }, h0, starts)) === "③W:new,②W:new");
      check("골목길 자동 다시 받기: 실패(line null)는 includeFailed 일 때만 'failed', 하루 3번까지",
        names(C.legsToFetch({ home: h0, legs: { "③W": { at: starts[0].at, line: null }, "②W": { at: starts[2].at, line: [[1, 2]] } } }, h0, starts, { includeFailed: true })) === "③W:failed" &&
        C.legsToFetch({ home: h0, legs: { "③W": { at: starts[0].at, line: null }, "②W": { at: starts[2].at, line: [[1, 2]] } } }, h0, starts).length === 0 &&
        C.sameStart([1, 2], [1, 2]) && !C.sameStart([1, 2], [1, 2.000001]) &&
        C.legsRetryAllowed(null, "2026-12-10", 3) && C.legsRetryAllowed({ date: "2026-12-10", count: 2 }, "2026-12-10", 3) &&
        !C.legsRetryAllowed({ date: "2026-12-10", count: 3 }, "2026-12-10", 3) && C.legsRetryAllowed({ date: "2026-12-09", count: 3 }, "2026-12-10", 3));

      const V = C.LEG_CMP_VERSION;
      check("골목길: 지금 비교 방식 전에 받은 것(cmp 없음·예전 두 길 형식 {via, a, b}·판 번호 다름)은 requireCmp 일 때 'nocmp' → 바로 다시 받음, cmp.v 맞으면 그대로",
        V === 3 &&
        names(C.legsToFetch({ home: h0, legs: { "③W": { at: starts[0].at, line: [[1, 2]] }, "②W": { at: starts[2].at, line: [[1, 2]], cmp: { v: V, cands: [] } } } }, h0, starts, { requireCmp: true })) === "③W:nocmp" &&
        names(C.legsToFetch({ home: h0, legs: { "③W": { at: starts[0].at, line: [[1, 2]], cmp: { via: "①W", a: {}, b: null, chosen: "a" } }, "②W": { at: starts[2].at, line: [[1, 2]], cmp: { v: V, cands: [] } } } }, h0, starts, { requireCmp: true })) === "③W:nocmp" &&
        names(C.legsToFetch({ home: h0, legs: { "③W": { at: starts[0].at, line: [[1, 2]], cmp: { cands: [] } }, "②W": { at: starts[2].at, line: [[1, 2]], cmp: { v: V, cands: [] } } } }, h0, starts, { requireCmp: true })) === "③W:nocmp" &&
        C.legsToFetch({ home: h0, legs: { "③W": { at: starts[0].at, line: [[1, 2]] }, "②W": { at: starts[2].at, line: [[1, 2]] } } }, h0, starts).length === 0);

      // 집 → 시작점 두 길 비교: (가) 집 → 시작점 그대로 / (나) 가장 가까운 서쪽 인도 점 → 인도 따라 시작점
      {
        const PT = CFG.POINTS, X = CFG.crosswalks;
        check("골목길 비교: 집과 가장 가까운 서쪽 인도 점 (①W 북쪽 집 → ①W, ③W 옆 집 → ③W)",
          C.nearestNamed({ lat: PT["①W"][0] + 0.001, lon: PT["①W"][1] - 0.002 }, CFG.SIDEWALK_W_NAMES, PT) === "①W" &&
          C.nearestNamed({ lat: PT["③W"][0], lon: PT["③W"][1] - 0.003 }, CFG.SIDEWALK_W_NAMES, PT) === "③W" &&
          C.nearestNamed(null, CFG.SIDEWALK_W_NAMES, PT) === null);
        const swLine = (a, b) => { const i = CFG.SIDEWALK_W_NAMES.indexOf(a), j = CFG.SIDEWALK_W_NAMES.indexOf(b);
          return CFG.SIDEWALK_W_NAMES.slice(Math.min(i, j), Math.max(i, j) + 1).map((n) => PT[n]); };
        const kinds = (xs) => xs.map((x) => x.kind + (x.key ? ":" + x.key : "")).join(",");
        check("골목길 비교: 서쪽 인도 ①W → ③W 는 강서로 횡단보도를 건너지 않음 (끝에 닿기만 함)",
          C.legCrossings(swLine("①W", "③W"), X, []).length === 0, kinds(C.legCrossings(swLine("①W", "③W"), X, [])));
        check("골목길 비교: ③W → ③E 로 가로지르면 ③ 다이소 앞 신호 횡단보도",
          kinds(C.legCrossings([[PT["③W"][0], PT["③W"][1] - 0.0003], PT["③W"], PT["③E"], [PT["③E"][0], PT["③E"][1] + 0.0003]], X, [])) === "signal:daiso");
        check("골목길 비교: 서쪽 인도 ③W → ④남W 는 ④ 서쪽 옆길 횡단보도(신호표 있음)를 인도 따라 건넘",
          kinds(C.legCrossings(swLine("③W", "④남W"), X, [])) === "signal:sideWest", kinds(C.legCrossings(swLine("③W", "④남W"), X, [])));
        const L1 = [[37.5530, 126.8300], [37.5530, 126.8330]]; // 동서로 약 265m
        const osm = [{ lat: 37.55304, lon: 126.8310, signal: true }, { lat: 37.5530, lon: 126.8320, signal: false },
          { lat: 37.5540, lon: 126.8315, signal: true }, { lat: X.daiso.lat, lon: X.daiso.lon, signal: true }];
        const xs1 = C.legCrossings(L1, X, osm);
        check("골목길 비교: OSM 횡단보도 10m 안 → 신호등 있으면 'nodata'(신호표에 없음), 없으면 'plain', 멀거나 config 와 같은 곳은 뺌 (거리 순)",
          kinds(xs1) === "nodata,plain" && xs1[0].alongM > 80 && xs1[0].alongM < 100 && xs1[1].alongM > xs1[0].alongM, kinds(xs1));
        // 대기: 주기 100초·초록 20초 신호, 30초에 도착(빨간불) → 다음 초록(100초)까지 70초 대기
        const fake = (source) => () => ({ paramsAt: () => ({ params: { cycle_sec: 100, green_sec: 20, phase_sec: 0 }, source, until: Infinity }) });
        const cw1 = { k: { crosswalk_id: 1, direction: "X", length_m: 10 } };
        const line100 = [[37.55, 126.83], [37.55 + 100 / 111195, 126.83]];
        const tm = C.legTiming(line100, [{ kind: "signal", key: "k", alongM: 30 }, { kind: "nodata", alongM: 50 }, { kind: "plain", alongM: 60 }], cw1,
          { speedMps: 1, nowSod: 0, marginSec: 0, modelFor: fake("table") });
        check("골목길 시간: 걷기 = 거리 ÷ 속도, 신호 횡단보도 대기 = 닿는 시각 기준(30초 도착 → 다음 초록 100초까지 70초), 신호 정보 없는 횡단보도는 대기 0 + 표시",
          Math.abs(tm.distM - 100) <= 1 && Math.abs(tm.walkSec - 100) <= 1 && tm.waitSec === 70 && tm.totalSec === tm.walkSec + 70 &&
          tm.signals === 1 && tm.noData === 1 && tm.plain === 1 && tm.worstUsed === 0, J(tm));
        const tw = C.legTiming(line100, [{ kind: "signal", key: "k", alongM: 30 }], cw1, { speedMps: 1, nowSod: 0, marginSec: 0, modelFor: fake("none") });
        check("골목길 시간: 그 시간대 신호 정보 없음 → 최악 대기(주기 − 초록 = 80초)", tw.waitSec === 80 && tw.worstUsed === 1, J(tw));
        const tn = C.legTiming(line100, [{ kind: "signal", key: "k", alongM: 30 }], cw1, { speedMps: 1, nowSod: 0, marginSec: 0, modelFor: null });
        check("골목길 시간: 신호표를 못 읽으면 대기 0 + 신호 정보 없음으로 셈", tn.waitSec === 0 && tn.noData === 1);
        const NM = CFG.SIDEWALK_W_NAMES;
        check("골목길 후보 고르기: 걷는 시간 가장 적은 것, 5초 이내면 강서로에 더 북쪽에서 나오는 것, 같은 곳이면 시간 적은 것, 실패는 빼고, 다 없으면 null (기본 5초)",
          C.chooseCandidate([{ via: "③W", totalSec: 300, joinLat: 37.549 }, { via: "②W", totalSec: 305, joinLat: 37.5508 }], NM, 5) === "②W" &&
          C.chooseCandidate([{ via: "③W", totalSec: 300, joinLat: 37.549 }, { via: "②W", totalSec: 306, joinLat: 37.5508 }], NM, 5) === "③W" &&
          C.chooseCandidate([{ via: "③W", totalSec: 300, joinLat: 37.549 }, { via: "②W", totalSec: 310, joinLat: 37.5508 }], NM) === "③W" &&
          C.chooseCandidate([{ via: "④북W", totalSec: 294, joinLat: 37.54797 }, { via: "④NW", totalSec: 291, joinLat: 37.54797 }], NM, 5) === "④NW" &&
          C.chooseCandidate([{ via: "③W", totalSec: 300 }, { via: "①W", totalSec: 304 }], NM, 5) === "①W" &&
          C.chooseCandidate([{ via: "①W", failed: true }, { via: "③W", totalSec: 900 }], NM, 5) === "③W" &&
          C.chooseCandidate([{ via: "①W", failed: true }], NM, 5) === null);
        // 후보 전부: 시작점 ③W, 집은 ③ 서쪽 (가짜 좌표, 경도 126.833 줄). (가) OSRM 은 남쪽 ④ 옆길로 강서로에 나가 북쪽으로 되돌아옴(지나침 약 140m)
        const HX = [37.5500, 126.8330], LON_W = 126.8330;
        const RAW = {
          "③W": [HX, [37.5482, LON_W], [37.5482, 126.8363], [PT["③W"][0], 126.8363], PT["③W"]],
          "②W": [HX, [PT["②W"][0], LON_W], [PT["②W"][0], 126.8363], PT["②W"]],
          "①W": [HX, [PT["①W"][0], LON_W], [PT["①W"][0], 126.8363], PT["①W"]],
        };
        const asked = [];
        const lc = C.legCandidates({ start: { name: "③W", at: PT["③W"] }, names: NM, points: PT, sidewalk: CFG.GANGSEO_SIDEWALK_W,
          raw: (v) => { asked.push(v); return RAW[v] || null; }, stats: null, speedMps: 1 });
        const cv = (v) => lc.cands.find((c) => c.via === v);
        check("골목길 후보: 시작점보다 북쪽 서쪽 인도 점(①W·②W) 각각 + (가), 북 → 남 순서로 목표마다 한 번",
          J(asked) === J(["①W", "②W", "③W"]) && J(lc.cands.map((c) => c.via)) === J(["①W", "②W", "③W"]), J(asked));
        check("골목길 후보: (가)가 시작점을 남쪽에서 지나쳐(약 140m) 되돌아오면 그 인도 구간이 선에 들어 있으므로 거리 = 선 길이 (두 번 세지 않음) → ②W 거쳐 가는 후보가 이김",
          cv("③W").overshootM > 120 && cv("③W").overshootM < 160 && cv("②W").overshootM === 0 && cv("③W").addedM === 0 &&
          Math.abs(cv("③W").distM - C.lineLengthM(lc.lines["③W"])) <= 1 && Math.abs(cv("②W").distM - C.lineLengthM(lc.lines["②W"])) <= 1 &&
          cv("③W").totalSec === cv("③W").walkSec && Math.abs(cv("③W").walkSec - cv("③W").distM) <= 1 && !("waitSec" in cv("③W")) &&
          lc.chosen === "②W" && cv("②W").totalSec < cv("③W").totalSec && cv("②W").totalSec < cv("①W").totalSec, J(lc.cands));
        const rA = C.resolveRoutes(CFG).find((r) => r.id === "A");
        check("골목길 후보: (나) 선 = 집 → ②W → 서쪽 인도 따라 ③W, 고른 선(골목길 + 경로 A)은 10m 넘게 되돌아가지 않음",
          J(lc.lines["②W"][lc.lines["②W"].length - 1]) === J(PT["③W"]) && lc.lines["②W"].some((q) => Math.abs(q[0] - PT["②W"][0]) < 1e-7) &&
          C.backtrackM(lc.lines[lc.chosen].concat(rA.path)) <= 10, C.backtrackM(lc.lines[lc.chosen].concat(rA.path)));
        check("골목길 후보: OSRM 실패한 목표는 '받지 못함' 후보, 시작점이 서쪽 인도 점이 아니면 (가)만",
          C.legCandidates({ start: { name: "③W", at: PT["③W"] }, names: NM, points: PT, sidewalk: CFG.GANGSEO_SIDEWALK_W,
            raw: (v) => (v === "①W" ? null : RAW[v]), speedMps: 1 }).cands[0].failed === true &&
          C.legCandidates({ start: { name: "X", at: PT["③W"] }, names: NM, points: PT, sidewalk: CFG.GANGSEO_SIDEWALK_W,
            raw: () => RAW["③W"], speedMps: 1 }).cands.length === 1);
        // 옆길(④ 서쪽 옆길) 가운데선으로 와서 ④NW 보다 11m 남쪽에서 강서로 인도에 닿음 → 지나침은 세되, 선은 모서리로 바로 (갈고리 없음)
        const yS = PT["④NW"][0] - 0.0001;
        const ci = C.cleanLegInfo([[yS, 126.8320], [yS, 126.8355], [yS, 126.83600], [yS, 126.8363], [PT["④NW"][0], 126.8363], PT["④NW"]],
          PT["④NW"], CFG.GANGSEO_SIDEWALK_W);
        const rC = C.resolveRoutes(CFG).find((r) => r.id === "C");
        check("골목길 정리: 옆길 입구(12m 이하)에서 시작점을 지나친 것은 overshootM 으로 알리고, 선은 끝 20m 를 버리고 바로 시작점으로 → 경로 C 와 이어도 되돌아감 10m 이하",
          ci.overshootM > 9 && ci.overshootM <= 12 && J(ci.line[ci.line.length - 1]) === J(PT["④NW"]) &&
          !ci.line.some((q) => Math.abs(q[0] - yS) < 1e-9 && q[1] > 126.8359) && C.backtrackM(ci.line.concat(rC.path)) <= 10 && ci.snapped === true,
          J(ci) + " back=" + C.backtrackM(ci.line.concat(rC.path)));
        // 같은 OSRM 선을 후보로: 선에서 지나침(약 11m)을 잘라냈으니 그만큼만 거리·시간에 더함
        const RAW_NW = [[yS, 126.8320], [yS, 126.8355], [yS, 126.83600], [yS, 126.8363], [PT["④NW"][0], 126.8363], PT["④NW"]];
        const lcN = C.legCandidates({ start: { name: "④NW", at: PT["④NW"] }, names: NM, points: PT, sidewalk: CFG.GANGSEO_SIDEWALK_W,
          raw: (v) => (v === "④NW" ? RAW_NW : null), speedMps: 1 });
        const cN = lcN.cands.find((c) => c.via === "④NW");
        check("골목길 후보: 지나침 12m 이하로 선을 줄인 (가)만 지나침을 거리·시간에 더함 (거리 = 선 길이 + 지나침), 선에 들어 있는 지나침은 안 더함",
          cN.addedM === Math.round(ci.overshootM) && cN.addedM > 9 &&
          Math.abs(cN.distM - (C.lineLengthM(lcN.lines["④NW"]) + cN.addedM)) <= 1 && cN.totalSec === cN.walkSec, J(cN));
        // 집 출발 카드: 첫 걷기 = 골목길 + 시작점 → 첫 횡단보도 (config 손입력 거리 대신)
        const rtA = C.resolveRoutes(CFG).find((r) => r.id === "A");
        const hA = C.withHomeLeg(rtA, 300, X), dHA = C.configLegDiff(rtA, 300, X);
        const cwFirst = { ...rtA, segments: rtA.segments.slice(rtA.segments.findIndex((s) => s.type === "crosswalk")) };
        check("집 출발 카드: 첫 걷기 구간 = 고른 골목길 거리 + 시작점 → 첫 횡단보도 (config 거리 대신), 골목길 없거나 첫 구간이 횡단보도면 그대로",
          hA.segments[0].distance_m === dHA.mineM && dHA.mineM >= 300 && hA.segments[0].fromLeg === true &&
          rtA.segments[0].distance_m !== hA.segments[0].distance_m && hA.segments.length === rtA.segments.length &&
          C.withHomeLeg(rtA, null, X) === rtA && C.withHomeLeg(cwFirst, 300, X) === cwFirst,
          J([rtA.segments[0].distance_m, hA.segments[0].distance_m, dHA]));
        const RA = C.resolveRoutes(CFG).find((r) => r.id === "A"), RB = C.resolveRoutes(CFG).find((r) => r.id === "B-1");
        const dA = C.configLegDiff(RA, 640, X), dA2 = C.configLegDiff(RA, 800, X), dB = C.configLegDiff(RB, 640, X);
        const RB3 = Object.assign({}, RB, { path: [CFG.POINTS["③W"]].concat(RB.path) });
        const dB3 = C.configLegDiff(RB3, 640, X);
        check("config 첫 구간과 비교: 경로 A 605m vs 골목길 640m → +35m(작음), 800m → 차이 큼, B-1 은 시작점 = ④ 북쪽 횡단보도 끝이라 더할 것 없음, 시작점이 횡단보도 앞이면 그 인도 거리 더함",
          dA.cfgM === 605 && dA.diffM === 35 && !dA.big && dA2.big && dB.cfgM === 751 && dB.mineM === 640 && dB3.mineM > 640 + 100, J([dA, dA2, dB, dB3]));
      }

      // 골목길 선 정리: 강서로 서쪽 인도선(config POINTS 를 이은 선) 동쪽(차도 안)으로 들어간 부분 자르기
      {
        const SW = CFG.GANGSEO_SIDEWALK_W;
        const rts0 = C.resolveRoutes(CFG);
        const st = rts0.find((r) => r.id === "A").path[0];   // ③ 서쪽 끝 (인도선 위)
        const LW = C.sidewalkLonAt(SW, st[0]);              // 시작점 위도에서 인도선 경도
        const westOf = (q) => q[1] <= C.sidewalkLonAt(SW, q[0]) + 1e-9;
        const dLon = (m) => m / (111320 * Math.cos(st[0] * Math.PI / 180));
        const dLat = (m) => m / 111320;
        // 집(서쪽 400m) → 골목 → 강서로 차도 가운데(동쪽 12m)로 들어갔다가 → 꺾여 시작점으로
        const raw = [[st[0] + dLat(300), LW - dLon(400)], [st[0] + dLat(120), LW - dLon(150)], [st[0] + dLat(40), LW - dLon(20)],
          [st[0] + dLat(35), LW + dLon(12)], [st[0] + dLat(-5), LW + dLon(12)], [st[0] + dLat(-3), LW + dLon(2)], st];
        const cl = C.cleanLeg(raw, st, SW);
        check("골목길 정리: 모든 점이 강서로 서쪽 인도선(점들을 이은 선) 서쪽(같거나), 마지막 점 = 시작점",
          cl.every(westOf) && J(cl[cl.length - 1]) === J(st) && J(cl[0]) === J(raw[0]), J(cl));
        check("골목길 정리: 인도선에 처음 닿는 곳에서 끊고 인도선을 따라 시작점으로 (차도 안 점 없음)",
          cl.length === 5 && near(cl[3][1], C.sidewalkLonAt(SW, cl[3][0]), 1e-9) && near(cl[3][0], st[0] + dLat(40) - (dLat(5) * 20 / 32), 2e-6), J(cl));
        // 멀리(② 북쪽)에서 인도선에 닿으면: 인도선 점(②W)을 따라 시작점(③W)까지
        const p2 = CFG.POINTS["②W"];
        const rawFar = [[p2[0] + dLat(60), p2[1] - dLon(300)], [p2[0] + dLat(30), p2[1] - dLon(10)], [p2[0] + dLat(25), p2[1] + dLon(15)], st];
        const clFar = C.cleanLeg(rawFar, st, SW);
        check("골목길 정리: 인도선이 점들을 이은 선이면 그 점들(②W)을 따라 시작점까지, 모든 점 인도선 서쪽",
          clFar.every(westOf) && clFar.some((q) => J(q) === J(p2)) && J(clFar[clFar.length - 1]) === J(st) &&
          clFar.slice(2).every((q, i) => q[0] <= clFar[i + 1][0] + 1e-9), J(clFar));
        const clNum = C.cleanLeg(raw, st, LW);
        check("골목길 정리: 경도 숫자를 주면 곧은 남북 선으로 (모든 점이 그 경도 서쪽, 마지막 = 시작점)",
          near(C.sidewalkLonAt(126.8, 37.5), 126.8, 1e-12) && clNum.every((q) => q[1] <= LW + 1e-9) && J(clNum[clNum.length - 1]) === J(st), J(clNum));
        // 인도선에 안 닿는 선: 가장 가까워진 점에서 인도선까지 옆으로 → 시작점
        const raw2 = [[st[0] + dLat(200), LW - dLon(300)], [st[0] + dLat(50), LW - dLon(30)], [st[0] + dLat(60), LW - dLon(60)]];
        const cl2 = C.cleanLeg(raw2, st, SW);
        check("골목길 정리: 인도선에 안 닿으면 가장 가까워진 점에서 끊고 인도선 → 시작점",
          cl2.length === 4 && near(cl2[2][1], C.sidewalkLonAt(SW, cl2[2][0]), 1e-9) && J(cl2[3]) === J(st) && cl2.every(westOf), J(cl2));
        // 시작점 근처 앞뒤로 겹치는 짧은 꺾임(30m 이하) 정리
        const raw3 = [[st[0] + dLat(200), LW - dLon(200)], [st[0] + dLat(20), LW - dLon(10)], [st[0] + dLat(35), LW - dLon(10)],
          [st[0] + dLat(15), LW - dLon(10)], [st[0] + dLat(10), LW]];
        const cl3 = C.cleanLeg(raw3, st, SW);
        const back = cl3.slice(1, -1).some((q, i) => q[0] > cl3[i][0] + 1e-9); // 남쪽으로 가다 북쪽으로 되돌아감
        check("골목길 정리: 앞뒤로 되돌아가는 짧은 꺾임(30m 이하) 지움", !back && J(cl3[cl3.length - 1]) === J(st), J(cl3));
        check("골목길 정리: 집이 인도선 동쪽이면 손대지 않음", J(C.cleanLeg([[st[0], LW + 0.001], st], st, SW)) === J([[st[0], LW + 0.001], st]));
      }

      check("걸은 길 기록 기능 없음 (계산 모듈에 기록 함수 없음)", typeof C.addRecordPoint === "undefined" && typeof C.recordToRoute === "undefined");

      // 도착
      check("도착: 교회 30m 안이면 도착, 밖이면 아님", C.isArrived({ lat: CFG.church.lat + 0.0002, lon: CFG.church.lon }, CFG.church, 30) &&
        !C.isArrived({ lat: CFG.church.lat + 0.0004, lon: CFG.church.lon }, CFG.church, 30) && CFG.ARRIVE_RADIUS_M === 30);

      // 음성
      const kinds = ["keep", "faster", "slower", "wait", "noinfo", "far", "done", "unknown", "nogps"];
      const texts = kinds.map((k) => C.voiceText({ kind: k, waitSec: 38 }));
      check("음성: 조금 빨리 걸으세요 / 천천히 가세요 / 그대로 가세요 / 신호 대기, 약 40초",
        texts[0] === "그대로 가세요" && texts[1] === "조금 빨리 걸으세요" && texts[2] === "천천히 가세요" && texts[3] === "신호 대기, 약 40초", J(texts));
      check("음성: '뛰'라는 말 없음", texts.every((t) => !t || !/뛰/.test(t)));
      const c1 = C.voiceCue(null, { kind: "faster" });
      check("음성: 안내가 바뀔 때만 (같은 안내는 되풀이 안 함), 빨리 = 진동 두 번",
        c1.text === "조금 빨리 걸으세요" && c1.vibrate.length === 3 && C.voiceCue("faster", { kind: "faster" }) === null &&
        C.voiceCue("faster", { kind: "keep" }).vibrate.length === 1 && C.voiceCue("keep", { kind: "far" }).text === null);

      // 실시간: 기준점이 없어도 방금 받은 값은 "실시간"
      const tr = C.updateTrack(null, { t: 1000000, state: "green", remaining: 12 }, null, {});
      const ch = C.chainFromTrack(tr, 1002000, H8, { freshSec: 20, hint: null });
      check("실시간: 주기 힌트가 없어 기준점을 못 잡아도 20초 안의 값은 실시간으로 씀 (버그 0)",
        !tr.anchor && ch && ch.fresh && C.makeSignalModel(null, 1, "X", { chain: ch }).stateAt(H8).source === "live", J(ch));

      // 이름 · 신호 없는 횡단보도
      check("⑤ 이름: '⑤ 교회 북쪽 횡단보도' (915 SW)", CFG.crosswalks.church915.label === "⑤ 교회 북쪽 횡단보도" &&
        CFG.crosswalks.church915.crosswalk_id === 915 && CFG.crosswalks.church915.direction === "SW", CFG.crosswalks.church915.label);
      check("지도에 없는 횡단보도(남쪽 등)는 넣지 않음: 횡단보도 8개 그대로", Object.keys(CFG.crosswalks).length === 8);
      check("신호 없는 횡단보도는 걷기 구간(대기 0초): config 의 crosswalk 는 모두 신호 교차로",
        rts.every((rt) => rt.segments.filter((x) => x.type === "crosswalk").every((x) => Number.isFinite(Number(x.crosswalkId || x.crosswalk_id)))));
    }
    if (sources && sources.app && sources.index) {
      const a = sources.app, h = sources.index;
      check("화면 흐름: 첫 화면(로고·GreenWalk·출발하기·톱니) → 실시간 확인 중 → 지도, 다시 계산 버튼",
        /id="screen-cover"/.test(h) && /id="btn-depart"[^>]*>출발하기</.test(h) && /id="btn-cover-settings"/.test(h) &&
        /id="screen-loading"[\s\S]*실시간 신호 확인 중/.test(h) && /id="btn-recalc"[^>]*>다시 계산</.test(h) &&
        /<section id="screen-main"[^>]*hidden/.test(h));
      check("자동 호출은 안내 모드에서만, 앱을 열 때·화면이 다시 켜질 때 전부 부르기(bootstrap) 없음",
        /if \(S\.phase !== "guide"\) return;/.test(a) && !/bootstrap/.test(a));
      check("요청에 집 위치·걸은 길을 넣는 코드 없음: /api/signal 은 ids 와 비밀 코드 헤더만",
        /fetch\(`\$\{CFG\.signalApiUrl\}\?ids=\$\{ids\.join\(","\)\}`, \{\s*headers: \{ "X-Access-Code": code \}/.test(a) &&
        !/fetch\([^)]*(loadHome|loadRecord|walkRecord|greenwalk\.home)/.test(a));
      check("주소로 찾기: Nominatim 주소 검색 1곳만 (나라 kr)",
        a.includes('"https://nominatim.openstreetmap.org/search?format=json&countrycodes=kr&limit=1&q="') &&
        (a.match(/nominatim/g) || []).length === 1);
      check("음성: ko-KR, 진동, Wake Lock(안 되면 '화면을 켜 두세요')",
        /u\.lang = "ko-KR"/.test(a) && /navigator\.vibrate/.test(a) && /navigator\.wakeLock\.request\("screen"\)/.test(a) &&
        />화면을 켜 두세요</.test(h));
      check("시간 제한: 서버의 T-Data 대기 8초(곳마다, 동시에), 출발하기 기다림 12초 (서버가 미국 iad1 이라 4초로는 모자람)",
        /const TIMEOUT_MS = 8000;/.test(sources.files["api/signal.js"] || "") && /AbortSignal\.timeout\(TIMEOUT_MS\)/.test(sources.files["api/signal.js"] || "") &&
        CFG.DEPART_TIMEOUT_MS === 12000 && CFG.DEPART_TIMEOUT_MS > 8000);
      check("말풍선이 도착 핀을 피함", /obstacles = \[\{ left: ch\.x - PIN_ANCHOR\[0\]/.test(a));
      check("집 출발 카드 시간은 골목길 기준 (GPS 가 경로 밖일 때 withHomeLeg), 오래된 실시간(5분) 버림 + 안내 중 알림, 골목길 비교는 걷는 시간만·5초",
        /const base = near \? rem\.route : C\.withHomeLeg\(rem\.route, homeLegM\(route\), CFG\.crosswalks\);/.test(a) &&
        /C\.isStaleObs\(s\.observedAt, nowMs, CFG\.LIVE_STALE_SEC\)/.test(a) && /stale > 0 \? "stale"/.test(a) &&
        /st === "stale"\) return \["warn", "실시간 값이 5분 넘게 오래됨/.test(a) && CFG.LIVE_STALE_SEC === 300 &&
        /const LEG_CLOSE_SEC = 5;/.test(a) && /<th>거리<\/th><th>시간<\/th><th>지나침<\/th>/.test(a));
      check("골목길: OSRM 은 ui.js 의 fetchHomeLegs 한 곳에서만, 집 저장·다시 받기·빠진 시작점 때만 (출발하기·안내 아님)",
        (a.match(/C\.osrmFootUrl\(/g) || []).length === 1 && /async function depart\(\)[\s\S]*?\n  \}/.exec(a)[0].indexOf("fetchHomeLegs") === -1 &&
        !/maybePoll[\s\S]{0,40}fetchHomeLegs/.test(a));
      check("골목길: 앱을 열 때 조용히 받기(시작점이 바뀌었거나 없으면 바로, 실패만 있으면 하루 3번), '다시 받기' 버튼 없음, 그릴 때 정리",
        /retryHomeLegsOnOpen\(\);/.test(a) && /legsRetryAllowed\(rec, today, LEG_RETRY_PER_DAY\)/.test(a) &&
        /if \(todo\.every\(\(t\) => t\.why === "failed"\)\) \{/.test(a) && /store\.legs\[st\.name\] = \{ at: \[st\.at\[0\], st\.at\[1\]\], line: res\.chosen \? res\.lines\[res\.chosen\] : null,/.test(a) &&
        /const res = C\.legCandidates\(\{ start: st, names,/.test(a) && /requireCmp: true/.test(a) && !/nearestNamed\(home/.test(a) &&
        !/btn-legs-refetch/.test(a + h) && /C\.cleanLeg\(e\.line, start, CFG\.GANGSEO_SIDEWALK_W\)/.test(a));
      check("지도만 크게 보기: 경로 카드 화면에서만(안내 모드 끔), 빈 곳 click 만(두 번 누름·움직임 취소), 선·알약은 지도로 안 넘김",
        /if \(S\.phase !== "results" \|\| \$\("screen-main"\)\.hidden\) return;/.test(a) && /map\.on\("dblclick zoomstart movestart"/.test(a) &&
        /bubblingMouseEvents: false/.test(a) && /function setMode\(mode\) \{\s*S\.mode = mode;\s*setMapOnly\(false\);/.test(a) &&
        !/home-map[\s\S]{0,300}onMapTap/.test(a));
      check("걸은 길 기록 삭제: 설정 스위치·시트·코드 없음, 앱을 열 때 greenwalk.walkRecord·recordOn 지움",
        !/rec-on|rec-count|btn-rec-clear|data-sheet="record"|loadRecord|addRecordPoint/.test(a + h) &&
        /localStorage\.removeItem\("greenwalk\.walkRecord"\);\s*localStorage\.removeItem\("greenwalk\.recordOn"\);/.test(a));
      check("안내 시작 전에는 GPS 를 계산에 안 씀(집에서 출발), 카드에 '집 출발 기준' 태그 없음",
        /function calcPos\(\) \{\s*if \(S\.phase !== "guide"\) \{ S\.gpsLost = false; return null; \}/.test(a) && !/tag">집 출발 기준/.test(a));
      check("안내시작은 집과 교회 사이에서만 (guideCheck → 안 되면 알림, 시작 안 함)",
        /\$\("btn-guide-start"\)\.addEventListener\("click", \(\) => \{\s*\/\/[^\n]*\n\s*const chk = guideCheck\(\);\s*if \(!chk\.ok\) \{/.test(a) &&
        a.includes("집과 교회 사이에서 안내를 시작할 수 있어요 · 지금 경로에서 ${kmText(chk.distM)}") && a.includes('"위치를 찾는 중이에요"'));
      check("지도 출처: '경로: OSRM / FOSSGIS' 는 골목길 선(OSRM)을 그릴 때만 (#map-credit)",
        /id="map-credit"[^>]*hidden>경로: OSRM \/ FOSSGIS<\/div>/.test(h) && /setCredit\(osrm\);/.test(a) &&
        /<li>골목길 경로: OSRM \/ FOSSGIS \(routing\.openstreetmap\.de\)<\/li>/.test(h) && /addAttribution\(OSRM_CREDIT\)/.test(a) &&
        /if \(leg\) leg\.osrm = true/.test(a) && !/addAttribution\('경로/.test(a));
      // 카카오맵 (안 되면 Leaflet 으로 대체)
      check("카카오맵: config 에 공개용 JavaScript 키 + 3초 제한", /^[0-9a-f]{32}$/.test(CFG.KAKAO_JS_KEY) && CFG.KAKAO_TIMEOUT_MS === 3000);
      check("카카오맵: SDK 는 autoload=false 로 불러오고, 숨은 지도에 타일이 와야 성공 (키·도메인 오류 걸러냄), 시간 넘으면 실패",
        /dapi\.kakao\.com\/v2\/maps\/sdk\.js\?appkey=" \+ encodeURIComponent\(key\) \+ "&autoload=false"/.test(a) &&
        /"tilesloaded", \(\) => finish\(true\)/.test(a) && /setTimeout\(\(\) => finish\(false\), timeoutMs \|\| 3000\)/.test(a) &&
        /s\.onerror = \(\) => finish\(false\)/.test(a));
      check("카카오맵: 안 뜨면 Leaflet 으로 대체 (map.js initMap), 좌표 순서 LatLng(lat, lng)",
        /L = kakao \? window\.GreenWalkKakaoL : window\.L;/.test(a) && /new \(K\(\)\.LatLng\)\(a\[0\], a\[1\]\)/.test(a) &&
        /function norm\(ll\) \{\s*if \(Array\.isArray\(ll\)\) return \[Number\(ll\[0\]\), Number\(ll\[1\]\)\];/.test(a) &&
        h.indexOf('src="kakao-map.js"') > 0 && h.indexOf('src="kakao-map.js"') < h.indexOf('src="map.js"'));
      check("카카오맵: 선·알약을 누른 click 은 지도 빈 곳 누름으로 치지 않음 (0.5초)", /Date\.now\(\) - \(A\.layerTapAt \|\| 0\) < 500/.test(a) &&
        /markLayerTap\(\);/.test(a));
      check("신호 알약이 도착 핀을 피함 (pillSide: 네 쪽 다 겹치면 조금씩 더 띄움)", /function pillSide/.test(a) && /rectsOverlap\([^)]*pin, 3\)/.test(a) &&
        /for \(const gap of \[6, 14, 22, 32, 44\]\)/.test(a));
    }
    // ── 이모티콘 금지: 모든 파일 ──
    if (sources && sources.files && Object.values(sources.files).every((x) => typeof x === "string")) {
      // 그림 문자(Extended_Pictographic) + 이모지 표시 선택자 + 아이콘처럼 쓰던 도형(이중 동그라미, 검은 동그라미 등)
      const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{25CE}\u{25CF}\u{25C9}\u{2B24}]/u;
      const bad = Object.entries(sources.files).filter(([, txt]) => EMOJI.test(txt))
        .map(([f, txt]) => f + ":" + txt.match(EMOJI)[0].codePointAt(0).toString(16));
      check("이모티콘 없음: 화면·코드·설정·테스트·README 파일 전부", bad.length === 0, bad.join(" "));
    } else {
      skip("이모티콘 검사 — 파일을 못 읽음 (웹 서버로 열기)");
    }


    // ════════════════ 속도 안내 규칙 1~3 ════════════════
    // 신호: 07시 100초 주기, 0~20초 초록. 횡단보도 5m, 평소 1 m/s → 필요 = 5 + 여유 5 = 10초
    const model = C.makeSignalModel(table, 1, "X");
    const G = (nowOff, D, fastMps) => C.speedGuidance({
      model, nowSod: H7 + nowOff, distance_m: D, length_m: 5,
      normalMps: 1, fastMps: fastMps === undefined ? 1.5 : fastMps, marginSec: 5 });
    let g = G(0, 5);
    check("규칙 1: 평소 속도로 건널 수 있음 → 그대로 가세요", g.kind === "keep" && g.text === "그대로 가세요" && g.tone === "green", J(g));
    g = G(0, 15);   // 평소 15초 도착(초록 5초 남음, 부족) / 빠른 걸음 10초 도착(10초 남음, 가능)
    check("규칙 2: 빠른 걸음으로는 가능 → 조금 빨리 (약 5.4km/h)", g.kind === "faster" && g.text === "조금 빨리 걸으세요 (약 5.4km/h)" && g.tone === "green", J(g));
    g = G(30, 100); // 평소 130초 도착(빨강→200초), 빠른 걸음 96.7초 도착 → 100초 초록을 잡음. 늦어도 110초 도착 → 100m/80초
    check("규칙 2: 빠른 걸음이면 더 이른 초록불 → 필요한 최소 속도(약 4.5km/h)", g.kind === "faster" && near(g.speedKmh, 4.5), J(g));
    g = G(30, 100, 1.2); // 빠른 걸음 113.3초 도착(초록 6.7초 남음, 부족) → 다음 초록 200초에 맞춰 100m/170초
    check("규칙 3: 빠른 걸음도 불가 → 천천히 가세요 (약 2.1km/h)", g.kind === "slower" && g.text === "천천히 가세요 (약 2.1km/h)" && g.tone === "red", J(g));
    g = G(30, 10, null); // 평소 40초 도착 → 100초 초록, 맞추려면 10m/70초 = 0.5km/h < 2 → 기다림
    check("규칙 3: 2km/h보다 느려야 하면 → 평소대로, 약 60초 기다려요", g.kind === "wait" && g.text === "평소대로 가세요, 약 60초 기다려요" && g.tone === "red", J(g));
    g = G(0, 15, null);
    check("빠른 걸음 속도가 없으면 규칙 2 건너뜀", g.kind !== "faster", J(g));
    g = G(0, 15, 0.8);
    check("빠른 걸음이 평소보다 느리면 무시", g.kind !== "faster", J(g));

    // "뛰세요"가 절대 나오지 않는지: 여러 시각·거리·속도 조합 전부 확인
    let bad = null, cnt = 0, overFast = null;
    const kinds = new Set(["keep", "faster", "slower", "wait", "unknown", "noinfo"]);
    for (let off = 0; off < 200; off += 1) {
      for (let D = 0; D <= 160; D += 7) {
        for (const vf of [null, 1.2, 1.5, 2.2]) {
          const x = G(off, D, vf);
          cnt++;
          if (/뛰|달려|run/i.test(x.text) || !kinds.has(x.kind)) bad = bad || { off, D, vf, x };
          if (x.kind === "faster" && x.speedKmh > C.mpsToKmh(vf) + 0.1) overFast = overFast || { off, D, vf, x };
        }
      }
    }
    check(`"뛰세요"는 어떤 경우에도 나오지 않음 (${cnt}가지 조합)`, bad === null, J(bad));
    check("빨리 걷기 안내 속도는 빠른 걸음 속도를 넘지 않음", overFast === null, J(overFast));

    // ════════════════ 안내 안정화 (8초 유지, 확실히 바뀔 때만) ════════════════
    const K = (kind, extra) => Object.assign({ kind, text: kind }, extra || {});
    let s = C.stabilizeGuidance(null, K("keep"), 0);
    check("안정화: 처음 안내는 바로 보임", s.shown.kind === "keep");
    s = C.stabilizeGuidance(s, K("faster"), 1000);
    s = C.stabilizeGuidance(s, K("faster"), 2000);
    s = C.stabilizeGuidance(s, K("faster"), 3000);
    check("안정화: 8초 전에는 안 바뀜", s.shown.kind === "keep", J(s));
    for (let t = 4000; t <= 8000; t += 1000) s = C.stabilizeGuidance(s, K("faster"), t);
    check("안정화: 8초 지나고 계속 같은 판단 → 바뀜", s.shown.kind === "faster" && s.since === 8000, J(s));
    for (const [t, k] of [[17000, "keep"], [18000, "faster"], [19000, "keep"], [20000, "faster"], [21000, "keep"]]) {
      s = C.stabilizeGuidance(s, K(k), t);
    }
    check("안정화: 판단이 오락가락하면 안 바뀜", s.shown.kind === "faster", J(s));
    s = C.stabilizeGuidance(s, K("faster", { speedKmh: 5.6 }), 22000);
    check("안정화: 같은 안내 안의 숫자는 바로 갱신", s.shown.speedKmh === 5.6 && s.since === 8000);

    // ════════════════ GPS로 건넜는지 ════════════════
    const cwE = { lat: 37.5, lon: 127.0, axis: "ew", length_m: 30 };
    const mx = 1 / (111320 * Math.cos(37.5 * Math.PI / 180)); // 동쪽 1m 의 경도
    const my = 1 / 111320;                                     // 북쪽 1m 의 위도
    let tr = C.updateCrossingTrack({}, cwE, { lat: 37.5, lon: 127.0 - 12 * mx });
    check("건넘 판단: 서쪽 끝에 있음", tr.side === -1 && !tr.crossed, J(tr));
    tr = C.updateCrossingTrack(tr, cwE, { lat: 37.5, lon: 127.0 });
    check("건넘 판단: 가운데는 판단 보류", tr.side === -1 && !tr.crossed);
    tr = C.updateCrossingTrack(tr, cwE, { lat: 37.5 + 3 * my, lon: 127.0 + 12 * mx });
    check("건넘 판단: 동쪽 끝으로 넘어가면 건넌 것", tr.crossed, J(tr));
    tr = {};
    for (let y = -40; y <= 40; y += 5) tr = C.updateCrossingTrack(tr, cwE, { lat: 37.5 + y * my, lon: 127.0 - 12 * mx });
    check("건넘 판단: 같은 쪽 인도를 따라 걸으면 건넌 게 아님", !tr.crossed && tr.side === -1, J(tr));
    const cwN = { lat: 37.5, lon: 127.0, axis: "ns", length_m: 20 };
    tr = C.updateCrossingTrack({}, cwN, { lat: 37.5 + 8 * my, lon: 127.0 });
    tr = C.updateCrossingTrack(tr, cwN, { lat: 37.5 - 8 * my, lon: 127.0 + 2 * mx });
    check("건넘 판단: 옆길(남북) 횡단", tr.crossed, J(tr));

    // ════════════════ 속도 검사 ════════════════
    check("속도 검사: 정상", C.validateSpeeds(4.5, 6, { min: 2, max: 8 }) === null);
    check("속도 검사: 빠른 걸음 ≤ 평소 → 오류", !!C.validateSpeeds(5, 5, { min: 2, max: 8 }) && !!C.validateSpeeds(5, 4, { min: 2, max: 8 }));
    check("속도 검사: 범위 밖 → 오류", !!C.validateSpeeds(1.5, null, { min: 2, max: 8 }) && !!C.validateSpeeds(4, 9, { min: 2, max: 8 }));
    check("속도 검사: 빠른 걸음 미설정 허용", C.validateSpeeds(4, null, { min: 2, max: 8 }) === null);
    check("formatHM: 분 올림", C.formatHM(10 * 3600 + 41 * 60 + 1) === "10:42" && C.formatHM(10 * 3600 + 42 * 60) === "10:42");

    // ════════════════ 실제 config.js 검사 ════════════════
    if (CFG) {
      const routes = C.resolveRoutes(CFG);
      check("config: 경로 6개 (A, B-1, B-2, C, D, E)", routes.map((x) => x.id).join(",") === "A,B-1,B-2,C,D,E");
      check("config: 모든 경로가 횡단보도 2개", routes.every((x) => x.segments.filter((s) => s.type === "crosswalk").length === 2));
      const keysOf = (id) => routes.find((x) => x.id === id).segments.filter((s) => s.type === "crosswalk").map((s) => s.key).join(">");
      check("config: 경로별 횡단보도 순서",
        keysOf("A") === "daiso>sideEast" && keysOf("B-1") === "gangseoNorth>sideEast" &&
        keysOf("B-2") === "sideWest>gangseoSouth" && keysOf("C") === "sideWest>church915" &&
        keysOf("D") === "naebalsan>sideEast" && keysOf("E") === "myeongdeokSouth>sideEast");
      const m1179 = (typeof INTERSECTION_1179 !== "undefined") ? INTERSECTION_1179 : null;
      check("config: 1179 방향은 INTERSECTION_1179 에서 옴", m1179 &&
        CFG.crosswalks.gangseoNorth.direction === m1179.gangseoNorth && CFG.crosswalks.sideWest.direction === m1179.sideWest &&
        CFG.crosswalks.gangseoSouth.direction === m1179.gangseoSouth && CFG.crosswalks.sideEast.direction === m1179.sideEast);
      check("config: 모든 횡단보도에 좌표·길이", Object.values(CFG.crosswalks).every((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon) && c.length_m > 0));
      check("config: 교회 좌표 있음, 실제 거리 표시(DISTANCES_ARE_EXAMPLES=false)", Number.isFinite(CFG.church.lat) && Number.isFinite(CFG.church.lon) && CFG.DISTANCES_ARE_EXAMPLES === false);
      const dists = (id) => routes.find((x) => x.id === id).segments.filter((s) => s.type === "walk").map((s) => s.distance_m).join(",");
      check("config: 걷는 거리", dists("A") === "605,146,336" && dists("B-1") === "751,0,336" &&
        dists("B-2") === "751,0,336" && dists("C") === "751,230,60" &&
        dists("D") === "520,305,336" && dists("E") === "459,487,336",
        ["A", "B-1", "B-2", "C", "D", "E"].map((id) => id + ":" + dists(id)).join(" "));
      const L = (k) => CFG.crosswalks[k].length_m;
      check("config: 횡단보도 길이", L("daiso") === 28 && L("gangseoNorth") === 28 && L("gangseoSouth") === 28 &&
        L("sideWest") === 23 && L("sideEast") === 23 && L("church915") === 25 &&
        L("myeongdeokSouth") === 28 && L("naebalsan") === 28);
      // 좌표는 전부 config.js 맨 위 POINTS(이름 붙은 점)에서 옴 — 숫자를 직접 비교하지 않고 POINTS 와 비교
      const PT = CFG.POINTS, cwc = (k) => CFG.crosswalks[k];
      const same = (q, name) => !!PT[name] && Math.abs(q[0] - PT[name][0]) < 1e-12 && Math.abs(q[1] - PT[name][1]) < 1e-12;
      check("config 좌표: 예전 경도 고정 모델(GEO·LON_W) 없음, 이름 붙은 점 POINTS 가 있음",
        typeof GEO === "undefined" && !("GANGSEO_LON_W" in CFG) && Object.keys(PT).length >= 20 &&
        Object.values(PT).every((q) => Array.isArray(q) && q.length === 2 && q[0] > 37.54 && q[0] < 37.56 && q[1] > 126.83 && q[1] < 126.84));
      check("config 좌표: 횡단보도 양 끝 = POINTS 의 이름, 가운데 = 양 끝의 가운데",
        Object.values(CFG.crosswalks).every((c) => Array.isArray(c.endNames) && same(c.ends[0], c.endNames[0]) && same(c.ends[1], c.endNames[1]) &&
          near(c.lat, (c.ends[0][0] + c.ends[1][0]) / 2, 1e-12) && near(c.lon, (c.ends[0][1] + c.ends[1][1]) / 2, 1e-12)));
      check("config 좌표: ④ 4개가 서로 다른 점",
        new Set(["gangseoNorth", "gangseoSouth", "sideWest", "sideEast"].map((k) => cwc(k).lat + "," + cwc(k).lon)).size === 4);
      check("config 좌표: 강서로 횡단보도는 서쪽 끝 → 동쪽 끝 (W 이름, 경도 작은 쪽이 먼저)",
        ["daiso", "gangseoNorth", "gangseoSouth", "church915", "myeongdeokSouth", "naebalsan"].every((k) =>
          cwc(k).axis === "ew" && /W$/.test(cwc(k).endNames[0]) && /E$/.test(cwc(k).endNames[1]) && cwc(k).ends[0][1] < cwc(k).ends[1][1]));
      check("config 좌표: 옆길 횡단보도는 남-북 (북쪽 끝 먼저)",
        ["sideWest", "sideEast"].every((k) => cwc(k).axis === "ns" && cwc(k).ends[0][0] > cwc(k).ends[1][0]));
      check("config: 교회 = POINTS 의 '교회', ⑤ 횡단보도 가운데보다 동쪽", same([CFG.church.lat, CFG.church.lon], "교회") &&
        CFG.church.lon > cwc("church915").lon);
      const has = (path, pt) => path.some((p) => Math.abs(p[0] - pt[0]) < 1e-9 && Math.abs(p[1] - pt[1]) < 1e-9);
      check("경로 선(path): POINTS 이름 순서(pathNames)로 만든 선 (VIA 중간 점 포함), 모르는 이름 없음",
        routes.every((r) => Array.isArray(r.pathNames) && r.pathNames.every((n) => !!PT[n]) &&
          (Object.keys(CFG.VIA).length ? r.path.length >= r.pathNames.length : r.path.length === r.pathNames.length && r.pathNames.every((n, i) => same(r.path[i], n)))));
      check("경로 선(path): 모두 강서로 서쪽 인도에서 시작해 교회에서 끝남 (집 좌표 없음)",
        routes.every((r) => r.path.length >= 3 && /W$/.test(r.pathNames[0]) && r.pathNames[r.pathNames.length - 1] === "교회" &&
          r.path[r.path.length - 1][0] === CFG.church.lat && r.path[r.path.length - 1][1] === CFG.church.lon));
      const startOf = (id) => routes.find((r) => r.id === id).path[0];
      const START_OF = { "A": "③W", "B-1": "④북W", "B-2": "④NW", "C": "④NW", "D": "②W", "E": "①W" };
      check("경로 선(path): 경로마다 자기 출발점 = 첫 횡단보도 바로 앞 서쪽 인도 (A=③W, B-1=④북W, B-2·C=④NW, D=②W, E=①W)",
        routes.length === 6 && routes.every((r) => r.pathNames[0] === START_OF[r.id] && same(startOf(r.id), START_OF[r.id])),
        routes.map((r) => r.id + ":" + r.pathNames[0]).join(" "));
      check("경로 선(path): 출발점은 모두 강서로 서쪽 인도선 위의 점 (골목길이 여기서 끝남)",
        routes.every((r) => CFG.SIDEWALK_W_NAMES.includes(r.pathNames[0])));
      check("되돌아감 검사: 곧은 선 0m, 50m 갔다가 같은 길로 돌아오면 약 50m, 좁은 ㄷ자(옆으로 4m)도 잡음",
        C.backtrackM([[37.549, 126.836], [37.548, 126.836]]) === 0 &&
        Math.abs(C.backtrackM([[37.549, 126.836], [37.5485, 126.836], [37.54895, 126.836]]) - 50) <= 2 &&
        C.backtrackM([[37.549, 126.836], [37.5485, 126.836], [37.5485, 126.83605], [37.54895, 126.83605]]) > 30 &&
        C.backtrackM([[37.549, 126.836], [37.5485, 126.836], [37.5485, 126.8364], [37.549, 126.8364]]) === 0);
      check("경로 선(path): 어떤 경로도 30m 넘게 왔던 길을 되돌아가지 않음 (VIA 포함, 2m 간격)",
        routes.every((r) => C.backtrackM(r.path) <= 30), routes.map((r) => r.id + ":" + C.backtrackM(r.path) + "m").join(" "));
      check("경로 선(path): 강서로 서쪽 인도선도 되돌아가지 않음", C.backtrackM(CFG.GANGSEO_SIDEWALK_W) <= 30, C.backtrackM(CFG.GANGSEO_SIDEWALK_W) + "m");
      // OSM 강서로 중심선(way 517278695, ④ 남쪽에서 동쪽으로 휨) — 인도선은 여기서 서쪽으로 10~20m (차도 위가 아님)
      const OSM_CENTER = [[37.54797, 126.8363198], [37.5477678, 126.83632], [37.54717, 126.83632], [37.54702, 126.8363251], [37.54676, 126.83634],
        [37.546523, 126.8363795], [37.54646, 126.83639], [37.5464178, 126.8364002], [37.5462208, 126.8364477], [37.54617, 126.83646],
        [37.5459715, 126.8365451], [37.5458018, 126.8366203]];
      const dense = (ln) => ln.flatMap((q, i) => i ? Array.from({ length: 10 }, (_, k) => [ln[i - 1][0] + (q[0] - ln[i - 1][0]) * (k + 1) / 10, ln[i - 1][1] + (q[1] - ln[i - 1][1]) * (k + 1) / 10]) : [q]);
      const swSouth = CFG.GANGSEO_SIDEWALK_W.filter((q) => q[0] < 37.5477 && q[0] > 37.5458);
      const between = (r, a, b) => { const p = r.path; const i = p.findIndex((q) => same(q, a)), k = p.findIndex((q) => same(q, b)); return p.slice(i, k + 1); };
      const cRoute = between(routes.find((r) => r.id === "C"), "④남W", "⑤W");
      const offs = (ln) => dense(ln).map((q) => C.distToLineM({ lat: q[0], lon: q[1] }, OSM_CENTER));
      check("경로 선(path): ④ 남쪽 휘는 구간에서 C 선·서쪽 인도선이 OSM 강서로 중심선에서 10~20m (차도로 안 들어감)",
        cRoute.length >= 5 && swSouth.length >= 4 && offs(cRoute).every((d) => d >= 10 && d <= 20) && offs(swSouth).every((d) => d >= 10 && d <= 20),
        Math.min(...offs(cRoute)).toFixed(1) + "~" + Math.max(...offs(cRoute)).toFixed(1));
      const aRoute = between(routes.find((r) => r.id === "A"), "④남E", "⑤E");
      check("경로 선(path): 같은 구간 동쪽 인도(④남E → ⑤E)도 중심선에서 10~20m",
        aRoute.length >= 5 && offs(aRoute).every((d) => d >= 10 && d <= 20), Math.min(...offs(aRoute)).toFixed(1) + "~" + Math.max(...offs(aRoute)).toFixed(1));
      check("config: ⑤ = OSM 강서로 횡단보도 점(node 5321129065) 을 가운데로, 길이 25m",
        near(cwc("church915").lat, 37.5458018, 2e-6) && near(cwc("church915").lon, 126.8366203, 2e-6) &&
        Math.abs(C.haversineMeters(cwc("church915").ends[0][0], cwc("church915").ends[0][1], cwc("church915").ends[1][0], cwc("church915").ends[1][1]) - 25) < 0.5);
      check("config: 교회 = OSM 건물(way 477484969) 서쪽 벽 가운데, ⑤E 에서 남동쪽 50m 안",
        near(CFG.church.lat, 37.5455314, 1e-6) && near(CFG.church.lon, 126.8370871, 1e-6) &&
        C.haversineMeters(PT["⑤E"][0], PT["⑤E"][1], CFG.church.lat, CFG.church.lon) < 50 && CFG.church.lat < PT["⑤E"][0]);
      check("경로 선(path): 건너는 횡단보도의 양 끝을 모두 지남",
        routes.every((r) => r.segments.filter((x) => x.type === "crosswalk").every((x) => has(r.path, x.ends[0]) && has(r.path, x.ends[1]))),
        routes.map((r) => r.id).join());
      check("경로 선(path): C 는 ④ 아래로 서쪽 인도(④SW → ④남W → ⑤W), 나머지는 동쪽 인도로 ⑤E",
        J(routes.find((r) => r.id === "C").pathNames.slice(-5)) === J(["④SW", "④남W", "⑤W", "⑤E", "교회"]) &&
        ["A", "B-1", "B-2", "D", "E"].every((id) => { const n = routes.find((r) => r.id === id).pathNames; return n.includes("⑤E") && !n.includes("⑤W"); }));
      check("config: 강서로 서쪽 인도선 = POINTS 의 W 점들을 이은 선 (북 → 남)",
        CFG.SIDEWALK_W_NAMES.every((n) => !!PT[n] && /W$/.test(n)) && CFG.GANGSEO_SIDEWALK_W.length >= CFG.SIDEWALK_W_NAMES.length &&
        CFG.GANGSEO_SIDEWALK_W.every((q, i, a) => i === 0 || q[0] <= a[i - 1][0] + 1e-9));
      check("config: GPS 거리는 경로 첫 지점 1.5km 이내만", CFG.GPS_MAX_FROM_START_M === 1500);
      check("경로 선(path): 말풍선 위치 있음", routes.every((r) => r.bubble && r.bubble.at.length === 2));
      check("config: 실시간 요청 간격 10초", CFG.POLL_INTERVAL_MS === 10000);
      check("config: 실시간 유지 기준 20초", CFG.LIVE_MAX_AGE_SEC === 20);
      check("config: 하루 한도 1000, 900에서 멈춤, 제자리 5분·30m",
        CFG.DAILY_CALL_LIMIT === 1000 && CFG.DAILY_CALL_STOP === 900 && CFG.IDLE_WINDOW_MS === 300000 && CFG.IDLE_RADIUS_M === 30);
      // 실제 config 로 0m 구간이 있어도 계산됨 (B-1: 북쪽 강서로 → 동쪽 옆길 0m)
      const realTable = v3({ 1179: { ET: { "07": P(160, 36, 6.7) }, ST: { "07": P(160, 30, 78.7) } } });
      const rb1 = CR(routes.find((x) => x.id === "B-1"), realTable, 1.25, H7, { marginSec: 5 });
      check("config: 0m 구간이 있는 B-1 계산됨, 두 번째 도착 = 첫 번째 건넌 직후",
        rb1.ok && near(rb1.steps[3].arrive, rb1.steps[1].crossStart + 28 / 1.25), J(rb1.error || ""));
    }

    // ════════════════ 남은 시간 "모름"(J2735 36001): 상태만 받기 ════════════════
    {
      check("36001: 서버 간추리기 — 남은 시간 3000(300초) 이상은 버리고(null) 상태는 남김",
        T.csToSec(36001) === null && T.csToSec(3000) === null && near(T.csToSec(2999), 299.9) &&
        (() => { const sm = T.summarizeSignal([{ itstId: "1091", trsmUtcTime: 1764460805000, wtPdsgRmdrCs: 36001,
          wtPdsgStatNm: "protected-Movement-Allowed" }], 1091); return sm.peds.WT.state === "green" && sm.peds.WT.remainingSec === null; })());
      check("36001: 앱 — 남은 시간 없음·300초 이상은 '모름'", C.isUnknownRemaining(null) && C.isUnknownRemaining(3600.1) &&
        C.isUnknownRemaining(300) && !C.isUnknownRemaining(299.9) && !C.isUnknownRemaining(0));
      // 표: id 1 X 07시 100초 주기, 0~20초 초록 (06시는 구간 없음)
      const base = C.makeSignalModel(table, 1, "X");
      const mMatch = C.stateOnlyModel(base, { state: "green", sod: H7 + 10 });
      check("36001 + 상태 일치(신호표도 초록) → 신호표 숫자 그대로 ('예상', 정보 있음)", mMatch.stateCheck === "match" &&
        mMatch.stateAt(H7 + 10).source === "table" && near(mMatch.stateAt(H7 + 10).remaining, 10) && mMatch.stateAt(H7 + 10).reliable);
      const mBad = C.stateOnlyModel(base, { state: "red", sod: H7 + 10 });
      check("36001 + 상태 불일치 → '신호 시간 모름' (source none, 받은 색 기억)", mBad.stateCheck === "mismatch" &&
        mBad.obsState === "red" && mBad.stateAt(H7 + 10).source === "none" && mBad.stateAt(H7 + 10).unknownTime);
      const mNoSeg = C.stateOnlyModel(base, { state: "green", sod: H7 - 1800 });
      check("36001 + 그 시각 신호표 구간 없음 → '신호 시간 모름'", mNoSeg.stateCheck === "mismatch");
      const rt1 = { id: "S", name: "경로 S", segments: [{ type: "walk", label: "w", distance_m: 10 },
        { type: "crosswalk", key: "k", label: "k", crosswalk_id: 1, direction: "X", length_m: 5 }] };
      const rM = C.computeRoute(rt1, 1, H7 + 10, { modelFor: () => mMatch, marginSec: 5 });
      const rB = C.computeRoute(rt1, 1, H7 + 10, { modelFor: () => mBad, marginSec: 5 });
      const rBw = C.computeRoute(rt1, 1, H7 + 10, { modelFor: () => mBad, marginSec: 5, worst: true });
      check("36001 경로 계산: 일치 → 정상(최악 대기 아님), 불일치 → 신호 시간 모름(최악 대기로 비교)",
        rM.ok && !rM.unreliable && rM.compareSod === rM.arriveSod &&
        rB.ok && rB.unreliable && rB.steps[1].unknownTime && C.routeSummary(rB, false).unknownTime &&
        near(rB.compareSod, rBw.arriveSod) && rB.compareSod > rB.arriveSod, J([rM.arriveSod, rB.arriveSod, rB.compareSod]));
    }

    // ════════════════ /api/signal 간추리기 (가짜 T-Data 응답) ════════════════
    const fake = [
      { itstId: "1179", trsmUtcTime: 1764460800000,
        etPdsgRmdrCs: 999, etPdsgStatNm: "protected-Movement-Allowed" },          // 오래된 행
      { itstId: "1179", trsmUtcTime: 1764460805000,
        etPdsgRmdrCs: 253, etPdsgStatNm: "stop-And-Remain",
        wtPdsgRmdrCs: 120, wtPdsgStatNm: "protected-Movement-Allowed",
        ntPdsgRmdrCs: 40, ntPdsgStatNm: "permissive-clearance",
        stPdsgRmdrCs: 300, stPdsgStatNm: "permissive-Movement-Allowed",
        swPdsgRmdrCs: null, swPdsgStatNm: "dark",
        ntStsgRmdrCs: 77, ntStsgStatNm: "stop-And-Remain" },                     // 차량 신호(무시)
      { itstId: "915", trsmUtcTime: 1764460806000, swPdsgRmdrCs: 50, swPdsgStatNm: "stop-And-Remain" },
    ];
    const sm = T.summarizeSignal(fake, 1179);
    check("간추리기: 최신 행 사용, observedAt", sm && sm.id === 1179 && sm.observedAt === 1764460805000, J(sm));
    check("간추리기: 0.1초 단위 → 초 (253 → 25.3)", sm.peds.ET.state === "red" && near(sm.peds.ET.remainingSec, 25.3), J(sm.peds.ET));
    check("간추리기: 초록 상태 3종",
      sm.peds.WT.state === "green" && sm.peds.NT.state === "green" && sm.peds.ST.state === "green" && near(sm.peds.WT.remainingSec, 12));
    check("간추리기: protected-clearance 도 초록 (대소문자 무시)",
      T.pedState("protected-clearance") === "green" && T.pedState("Protected-Clearance") === "green" && T.pedState("permissive-clearance") === "green");
    check("실시간 값 오래됨: 측정 시각이 5분(300초) 넘게 지나면 버림, observedAt 없으면 버리지 않음",
      C.isStaleObs(1000000 - 301000, 1000000, 300) && !C.isStaleObs(1000000 - 299000, 1000000, 300) &&
      !C.isStaleObs(null, 1000000, 300) && !C.isStaleObs(0, 1000000, 300));
    check("간추리기: 그 밖의 상태는 unknown, 잔여시간 없음 → null", sm.peds.SW.state === "unknown" && sm.peds.SW.remainingSec === null);
    check("간추리기: 보행신호만 (차량 신호·없는 방향 제외)",
      Object.keys(sm.peds).sort().join(",") === "ET,NT,ST,SW,WT" && !J(sm).includes("Stsg"), Object.keys(sm.peds).join(","));
    check("간추리기: 다른 교차로 행 섞여도 해당 id 만", T.summarizeSignal(fake, 915).peds.SW.state === "red" && near(T.summarizeSignal(fake, 915).peds.SW.remainingSec, 5));
    check("간추리기: 해당 교차로 없음 → null", T.summarizeSignal(fake, 21179) === null && T.summarizeSignal([], 1) === null);
    check("간추리기: 객체로 감싼 응답도 처리", T.summarizeSignal({ data: fake }, 1179).peds.ET.state === "red");
    check("간추리기: 이상한 잔여시간 → null", T.csToSec(-5) === null && T.csToSec("abc") === null && T.csToSec(undefined) === null && T.csToSec(0) === 0);
    check("상태 이름 대소문자 무시", T.pedState("STOP-AND-REMAIN") === "red" && T.pedState("Protected-Movement-Allowed") === "green" && T.pedState(null) === "unknown");

    let ids = T.parseIds("1179,21179,915");
    check("ids: 숫자 3개 → 정렬", ids.ok && ids.ids.join(",") === "915,1179,21179", J(ids));
    check("ids: 중복 제거", T.parseIds("1,1,2").ids.join(",") === "1,2");
    check("ids: 6개 → 거절", !T.parseIds("1,2,3,4,5,6").ok);
    check("ids: 5개 → 허용", T.parseIds("1,2,3,4,5").ok);
    check("ids: 숫자 아님 → 거절", !T.parseIds("12a").ok && !T.parseIds("1;2").ok && !T.parseIds("-1").ok && !T.parseIds("1.5").ok);
    check("ids: 빈 값 → 거절", !T.parseIds("").ok && !T.parseIds(null).ok);
  }

  if (typeof module !== "undefined" && module.exports) module.exports = runGreenWalkTests;
  else root.runGreenWalkTests = runGreenWalkTests;
})(typeof window !== "undefined" ? window : globalThis);
