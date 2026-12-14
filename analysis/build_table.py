"""Build signal_table.json v3 (weekday / saturday / sunday schedules) from filtered T-Data CSVs.

usage: python build_table.py old_signal_table.json out.json d1114.csv d1115.csv ...
 - Each red snapshot gives next green start = t + RMDR/10; each green snapshot gives green end.
 - Snapshots are pooled per day type; each minute of the day is fitted with a +-4 min window.
 - Consecutive minutes with the same cycle and phase (within 1.5 s) become one segment.
 - Minutes that do not fit (plan transitions, actuated behaviour, no data) are left out = "no info".
 - Gaps left after that are filled from the neighbouring segments (fill_gaps), marked "filled" (app shows "추정"):
     same cycle and phase within FILL_SAME_SEC -> one segment with that plan (filled: "same"),
     otherwise split at the middle: first half = previous segment, second half = next segment (filled: "split").
   The day wraps around (gap after the last segment continues to the first one).
 - NO_FILL: known irregular times are not filled (stay "no info"; the app compares routes with the worst wait there).
 - BIAS: remaining time reaches 0 about 0.7 s before the state really changes (validated on 13 days),
   so +0.7 s is added to green start/end.
"""
import sys, json, datetime as dt, numpy as np, pandas as pd

BIAS = 0.7
GREEN = {'protected-Movement-Allowed', 'permissive-Movement-Allowed', 'permissive-clearance'}
TARGET = {1179: ['ET', 'WT', 'NT', 'ST'], 21179: ['ET'], 915: ['SW'], 1091: ['WT'], 3162: ['ET', 'WT']}
DAYTYPE = {0: 'weekday', 1: 'weekday', 2: 'weekday', 3: 'weekday', 4: 'weekday', 5: 'saturday', 6: 'sunday'}
WIN = 4 * 60
MIN_GREENS = 3        # distinct green starts needed in a window
MAX_SPREAD = 1.5      # 90th pct deviation allowed (s)
MIN_SEG_MIN = 10      # segments shorter than this are dropped
FILL_SAME_SEC = 2.0   # gap filling: neighbours with the same cycle and phases this close -> one "same" segment
DAY = 86400
# 채우지 않는 시간 (신호가 실제로 불규칙: 추정이 1초 이내 약 40%라 "정보 없음"으로 둠)
NO_FILL = {(1091, 'WT', 'weekday'): [(7 * 3600 + 52 * 60, 10 * 3600 + 13 * 60)]}

old_path, out_path, files = sys.argv[1], sys.argv[2], sys.argv[3:]

rows = []
days_by_type = {'weekday': [], 'saturday': [], 'sunday': []}
for f in files:
    df = pd.read_csv(f, encoding='utf-8-sig', low_memory=False)
    t = pd.to_datetime(df.TRSM_UTC_TIME, unit='ms', utc=True).dt.tz_convert('Asia/Seoul')
    date = t.dt.date.mode()[0]
    dtype = DAYTYPE[date.weekday()]
    days_by_type[dtype].append(str(date))
    sod = (t.dt.hour * 3600 + t.dt.minute * 60 + t.dt.second + t.dt.microsecond / 1e6).values
    for iid, dirs in TARGET.items():
        m = (df.ITST_ID == iid).values
        for d in dirs:
            st = df[f'{d}_PDSG_STAT_NM'].fillna('').values
            rm = df[f'{d}_PDSG_RMDR_CS'].values
            ok = m & ~np.isnan(rm) & (rm < 3000)
            red = ok & (st == 'stop-And-Remain')
            grn = ok & np.isin(st, list(GREEN))
            for s0, r in zip(sod[red], rm[red]):
                rows.append((dtype, str(date), iid, d, 'start', s0, s0 + r / 10 + BIAS))
            for s0, r in zip(sod[grn], rm[grn]):
                rows.append((dtype, str(date), iid, d, 'end', s0, s0 + r / 10 + BIAS))
P = pd.DataFrame(rows, columns=['dtype', 'date', 'id', 'dir', 'kind', 'sod', 'ev'])

def circ_med(x, c):
    ref = x[0]
    diff = ((x - ref + c / 2) % c) - c / 2
    med = np.median(diff)
    return (ref + med) % c, np.percentile(np.abs(diff - med), 90)

def fit(ev):
    u = np.sort(ev)
    if len(u) < 5 or 1 + np.sum(np.diff(u) > 3) < MIN_GREENS:
        return None
    best = None
    for c in (150, 160):
        ph, sp = circ_med(ev % c, c)
        if best is None or sp < best[2]:
            best = (c, ph, sp)
    if best[2] > MAX_SPREAD:
        return None
    return best

def hhmm(s):
    s = int(round(s))
    return f'{s // 3600:02d}:{s % 3600 // 60:02d}'

def build(sub_s, sub_e, ndays):
    st = sub_s.sort_values('sod'); so = st.sod.values; ev = st.ev.values
    en = sub_e.sort_values('sod'); eso = en.sod.values; eev = en.ev.values
    fits = []
    for mnt in range(1440):
        c0 = mnt * 60 + 30
        lo, hi = np.searchsorted(so, [c0 - WIN, c0 + WIN])
        f = fit(ev[lo:hi]) if hi > lo else None
        fits.append(f)
    segs = []
    for mnt, f in enumerate(fits):
        if f is None:
            continue
        c, ph, sp = f
        if segs and segs[-1]['cycle_sec'] == c and segs[-1]['_end'] == mnt - 1 and \
                abs(((ph - segs[-1]['_ph'][0] + c / 2) % c) - c / 2) <= 1.5:
            segs[-1]['_end'] = mnt; segs[-1]['_ph'].append(ph)
        elif segs and segs[-1]['cycle_sec'] == c and mnt - segs[-1]['_end'] <= 30 and \
                abs(((ph - segs[-1]['_ph'][0] + c / 2) % c) - c / 2) <= 1.5 and \
                all(x is None for x in fits[segs[-1]['_end'] + 1:mnt]):
            # gap with no data at all, same plan on both sides -> bridge
            segs[-1]['_end'] = mnt; segs[-1]['_ph'].append(ph)
        else:
            segs.append(dict(cycle_sec=c, _start=mnt, _end=mnt, _ph=[ph]))
    out = []
    for s in segs:
        if s['_end'] - s['_start'] + 1 < MIN_SEG_MIN:
            continue
        c = s['cycle_sec']
        ph, _ = circ_med(np.array(s['_ph']), c)
        a, b = s['_start'] * 60, (s['_end'] + 1) * 60
        # green length from green-end snapshots in this segment
        lo, hi = np.searchsorted(eso, [a, b])
        g = None
        if hi - lo >= 5:
            pe, sp = circ_med(eev[lo:hi] % c, c)
            if sp <= 2:
                g = round((pe - ph) % c, 1)
        # how many distinct days support this segment
        lo2, hi2 = np.searchsorted(so, [a, b])
        days_seen = int(st.date.values[lo2:hi2].size and len(set(st.date.values[lo2:hi2])))
        out.append(dict(**{'from': hhmm(a), 'to': hhmm(b)}, from_sec=a, to_sec=b, cycle_sec=c,
                        phase_sec=round(ph, 1), green_sec=g, days_seen=days_seen, days_total=ndays))
    return out

def filled_seg(a, b, c, ph, g, how, ndays):
    return dict(**{'from': hhmm(a), 'to': hhmm(b)}, from_sec=a, to_sec=b, cycle_sec=c, phase_sec=round(ph, 1),
                green_sec=g, days_seen=0, days_total=ndays, filled=how)

def fill_gaps(segs, ndays, no_fill=()):
    """Fill every gap between measured segments (the day wraps around), except gaps that overlap a no_fill range.
    Returns the full list sorted by from_sec."""
    if not segs:
        return segs
    segs = sorted(segs, key=lambda x: x['from_sec'])
    out = list(segs)
    for i, p in enumerate(segs):
        n = segs[(i + 1) % len(segs)]
        a = p['to_sec']
        b = n['from_sec'] if i + 1 < len(segs) else n['from_sec'] + DAY   # last -> first of the (next) day
        if b <= a:
            continue
        if any(a < y1 and y0 < b for y0, y1 in no_fill):   # 불규칙한 시간 → 채우지 않음
            continue
        pieces = []
        d = ((n['phase_sec'] - p['phase_sec'] + p['cycle_sec'] / 2) % p['cycle_sec']) - p['cycle_sec'] / 2
        if p['cycle_sec'] == n['cycle_sec'] and abs(d) <= FILL_SAME_SEC:
            g = p['green_sec'] if p['green_sec'] is not None else n['green_sec']
            pieces.append((a, b, p['cycle_sec'], (p['phase_sec'] + d / 2) % p['cycle_sec'], g, 'same'))
        else:
            m = int(round((a + b) / 2 / 60)) * 60
            m = min(max(m, a), b)
            pieces.append((a, m, p['cycle_sec'], p['phase_sec'], p['green_sec'], 'split'))
            pieces.append((m, b, n['cycle_sec'], n['phase_sec'], n['green_sec'], 'split'))
        for x0, x1, c, ph, g, how in pieces:
            # cut at midnight
            for y0, y1 in ((x0, min(x1, DAY)), (max(x0, DAY) - DAY, x1 - DAY)):
                if y1 > y0:
                    out.append(filled_seg(y0, y1, c, ph, g, how, ndays))
    return sorted(out, key=lambda x: x['from_sec'])

old = json.load(open(old_path, encoding='utf-8'))
meta = {c['id']: {k: v for k, v in c.items() if k != 'directions'} for c in old['crosswalks']}
meta[3162] = dict(id=3162, name='명덕고교입구', map='①', lat=37.5526205, lon=126.836326, note='지도 ① (교차로 이름 일치, 좌표: 행정안전부 교차로 지도정보). 지금은 지도 표시만.')
if 1091 in meta:
    meta[1091].update(name='내발산초교앞', map='②', note='지도 ② 어클락 앞으로 추정(①과 ③ 사이 위치). 지금은 지도 표시만.')

table = dict(
    version=3,
    source='T-Data 신호제어기 신호 및 잔여시간 정보 (파일 데이터), ' + ', '.join(sorted(sum(days_by_type.values(), []))),
    day_types=dict(weekday=['mon', 'tue', 'wed', 'thu', 'fri'], saturday=['sat'], sunday=['sun']),
    days_used=days_by_type,
    holidays='공휴일은 확인 안 됨 → 신호표를 쓰지 말고 "신호 정보 없음"으로 처리 권장',
    how_to_use=('schedules[요일종류] 의 구간 중 from_sec <= 지금(하루 중 초, KST) < to_sec 인 구간을 찾는다. '
                '그 구간에서 (sod - phase_sec) % cycle_sec == 0 인 순간 보행 초록이 켜지고 green_sec 동안 유지된다. '
                'filled 가 있는 구간은 관측으로 맞춘 구간이 아니라 앞뒤 구간으로 채운 추정(same: 앞뒤 계획이 같음, split: 가운데에서 나눠 앞/뒤 계획). '
                '어느 구간에도 들지 않는 시각은 신호 정보 없음. '
                'phase_sec 에는 잔여시간 보정 +0.7초가 이미 들어 있다.'),
    validation=('18일 데이터(평일 11·토 4·일 3)로 하루씩 빼고 같은 요일종류의 다른 날만 써서 실제 초록 시작을 맞혀 본 결과(관측 구간): '
                '1179·21179·3162는 평일 99%·토 98~99%·일 85~100%가 1초 이내(2초 이내 99.6~100%). 915 SW는 2초 이내 97~100%(1초짜리 가짜 초록 제외). '
                '1091 WT는 평일 1초 이내 95%(7:52~10:13 불규칙 → 채우지 않고 정보 없음). 채운(filled, 추정) 구간은 1초 이내 약 64%(same 76~99%, split 56~59%).'),
    crosswalks=[],
)
for iid, dirs in TARGET.items():
    c = dict(meta[iid]); c['directions'] = {}
    for d in dirs:
        sub = P[(P.id == iid) & (P.dir == d)]
        sched = {}
        for dtp in ('weekday', 'saturday', 'sunday'):
            s = sub[sub.dtype == dtp]
            sched[dtp] = fill_gaps(build(s[s.kind == 'start'], s[s.kind == 'end'], len(days_by_type[dtp])), len(days_by_type[dtp]),
                                   NO_FILL.get((iid, d, dtp), ()))
        c['directions'][d] = dict(actuated=False, schedules=sched)
    if iid == 915:
        c['note'] = ('SW: 고정 주기. 18일 검증(1초짜리 가짜 초록 제외)에서 예정 시각 ±2초 '
                     '(평일 99.7%, 토 97%, 일 98%). 감응식 아님.')
    if iid == 1091:
        c['note'] = (c.get('note', '') + ' / 평일 7:52~10:13 은 주기가 불규칙해 신호표에서 빠짐(채우지 않음, 그 시간은 정보 없음 → 경로 비교는 최악 대기). 나머지 시간은 2초 이내 거의 100%.').strip(' /')
    table['crosswalks'].append(c)

json.dump(table, open(out_path, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
for c in table['crosswalks']:
    for d, v in c['directions'].items():
        for dtp, segs in v['schedules'].items():
            print(c['id'], d, dtp, ' | '.join(f"{s['from']}-{s['to']} {s['cycle_sec']}/{s['phase_sec']} g{s['green_sec']} ({s['days_seen']}/{s['days_total']}d)"
                                              + (f" [{s['filled']}]" if s.get('filled') else '') for s in segs))
