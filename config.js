/*
 * GreenWalk 설정 파일 — 경로는 여기서만 고치면 됩니다.
 *
 * ▶ 각 경로는 "구간(segments)" 목록입니다. 위에서 아래 순서로 걷습니다.
 *    - { type: "walk",      label, distance_m }                       : 걷는 구간
 *    - { type: "crosswalk", label, crosswalk_id, direction, length_m } : 횡단보도
 *   crosswalk_id / direction 은 signal_table.json 의 id / directions 키와 같아야 합니다.
 *
 * ▶ 거리 값(distance_m, length_m)은 지금은 "예시 값"입니다.  // 직접 입력
 *   실제 거리를 재서 채운 뒤 아래 DISTANCES_ARE_EXAMPLES 를 false 로 바꾸세요.
 *   (true 인 동안에는 결과 화면에 "예시 거리" 경고가 뜹니다.)
 *
 * ▶ 집 주소·좌표는 넣지 마세요. 거리(m)만 있으면 계산됩니다.
 */
window.GREENWALK_CONFIG = {
  // 신호표 파일. 일요일 데이터로 바꿀 때는 파일만 같은 이름으로 교체하면 됩니다.
  signalTableUrl: "signal_table.json",

  // 거리 값을 실제로 채웠으면 false 로 바꾸세요.
  DISTANCES_ARE_EXAMPLES: true,

  destinations: [
    {
      id: "church",
      label: "교회",
      routes: [
        {
          id: "A",
          name: "경로 A · ③ 다이소 앞 횡단보도",
          segments: [
            { type: "walk", label: "집 → ③ 다이소 앞 횡단보도", distance_m: 400 },   // 직접 입력
            { type: "crosswalk", label: "③ 다이소 앞 횡단보도",
              crosswalk_id: 21179, direction: "ET", length_m: 30 },                  // 직접 입력 (length_m)
            { type: "walk", label: "③ → 교회", distance_m: 300 },                     // 직접 입력
          ],
        },
        {
          id: "B",
          name: "경로 B · ④ 우장산역 사거리",
          segments: [
            { type: "walk", label: "집 → ④ 우장산역 사거리", distance_m: 350 },       // 직접 입력
            { type: "crosswalk", label: "④ 우장산역 사거리",
              crosswalk_id: 1179,
              direction: "ET",   // 강서로 횡단 방향. 실제로 건너는 쪽이 WT 이면 "WT" 로 바꾸세요.
              length_m: 35 },                                                         // 직접 입력 (length_m)
            { type: "walk", label: "④ → 교회", distance_m: 380 },                     // 직접 입력
          ],
        },
        {
          id: "C",
          name: "경로 C · ⑤ 교회 앞 횡단보도",
          segments: [
            { type: "walk", label: "집 → ⑤ 교회 앞 횡단보도", distance_m: 650 },      // 직접 입력
            { type: "crosswalk", label: "⑤ 교회 앞 횡단보도",
              crosswalk_id: 915, direction: "SW", length_m: 30 },                    // 직접 입력 (length_m)
            { type: "walk", label: "⑤ → 교회", distance_m: 40 },                      // 직접 입력
          ],
        },
      ],
    },
  ],

  // 걷는 속도 허용 범위 (km/h)
  speedLimitsKmh: { min: 2, max: 8 },
};
