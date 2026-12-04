"""Compare pedestrian signal patterns between two days.
usage: python compare_days.py dayA.csv dayB.csv
For each intersection/direction/hour: cycle, green, and phase (green-start second-of-day mod cycle).
"""
import sys, pandas as pd, numpy as np

GREEN = {'protected-Movement-Allowed', 'permissive-Movement-Allowed', 'permissive-clearance'}

def green_starts(path):
    df = pd.read_csv(path, encoding='utf-8-sig', low_memory=False)
    df['t'] = pd.to_datetime(df['TRSM_UTC_TIME'], unit='ms', utc=True).dt.tz_convert('Asia/Seoul')
    rows = []
    for iid, g in df.groupby('ITST_ID'):
        g = g.sort_values('t').reset_index(drop=True)
        seg = (g.t.diff().dt.total_seconds() > 3).cumsum()
        for c in [c for c in g.columns if c.endswith('PDSG_STAT_NM') and g[c].notna().any()]:
            d = c[:2]
            for _, h in g.groupby(seg):
                st = h[c].fillna('').isin(GREEN).values
                tt = h.t.reset_index(drop=True)
                ch = np.flatnonzero(np.diff(st.astype(int))) + 1
                starts = [k for k in ch if st[k]]
                ends = [k for k in ch if not st[k]]
                for a, b in zip(starts, starts[1:]):
                    e = [k for k in ends if a < k < b]
                    if not e:
                        continue
                    t0 = tt[a]
                    rows.append(dict(id=iid, dir=d, hour=t0.hour,
                                     sod=t0.hour * 3600 + t0.minute * 60 + t0.second + t0.microsecond / 1e6,
                                     cycle=(tt[b] - t0).total_seconds(),
                                     green=(tt[e[0]] - t0).total_seconds()))
    return pd.DataFrame(rows)

def summarize(r):
    out = []
    for (iid, d, hr), g in r.groupby(['id', 'dir', 'hour']):
        cyc = round(g.cycle.median())
        ph = (g.sod % cyc).values
        # circular median-ish: shift so values cluster, then median
        ref = ph[0]
        diff = ((ph - ref + cyc / 2) % cyc) - cyc / 2
        phase = (ref + np.median(diff)) % cyc
        spread = np.percentile(np.abs(diff - np.median(diff)), 90)
        out.append(dict(id=iid, dir=d, hour=hr, n=len(g), cycle=cyc,
                        green=round(g.green.median(), 1), phase=round(phase, 1), spread90=round(spread, 1)))
    return pd.DataFrame(out)

a, b = sys.argv[1], sys.argv[2]
sa, sb = summarize(green_starts(a)), summarize(green_starts(b))
m = sa.merge(sb, on=['id', 'dir', 'hour'], suffixes=('_A', '_B'))
m = m[(m.n_A >= 3) & (m.n_B >= 3)]
def pdiff(r):
    if r.cycle_A != r.cycle_B:
        return np.nan
    c = r.cycle_A
    return round(((r.phase_B - r.phase_A + c / 2) % c) - c / 2, 1)
m['phase_diff'] = m.apply(pdiff, axis=1)
m['same_cycle'] = m.cycle_A == m.cycle_B
m['green_diff'] = (m.green_B - m.green_A).round(1)
pd.set_option('display.width', 200)
cols = ['id', 'dir', 'hour', 'n_A', 'n_B', 'cycle_A', 'cycle_B', 'green_A', 'green_B', 'phase_A', 'phase_B', 'phase_diff', 'spread90_A', 'spread90_B']
print(m[cols].to_string(index=False))
m.to_csv('compare_result.csv', index=False)
ok = m[m.same_cycle]
print('\nrows compared:', len(m), ' same cycle:', int(m.same_cycle.sum()))
print('phase |diff| <= 2s:', int((ok.phase_diff.abs() <= 2).sum()), '/', len(ok))
