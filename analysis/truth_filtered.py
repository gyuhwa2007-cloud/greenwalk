# Real green starts only: green must last >= 5 s (drops 1-second data blips)
import pandas as pd, numpy as np, glob
GREEN={'protected-Movement-Allowed','permissive-Movement-Allowed','permissive-clearance'}
TARGET={1179:['ET','WT','NT','ST'],21179:['ET'],915:['SW'],1091:['WT'],3162:['ET','WT']}
out=[];blips=0
for f in sorted(glob.glob('d1[12]*.csv')):
    d=f[1:5]; df=pd.read_csv(f,encoding='utf-8-sig',low_memory=False)
    t=pd.to_datetime(df.TRSM_UTC_TIME,unit='ms',utc=True).dt.tz_convert('Asia/Seoul')
    df['sod']=(t.dt.hour*3600+t.dt.minute*60+t.dt.second+t.dt.microsecond/1e6).values
    for iid,dirs in TARGET.items():
        g=df[df.ITST_ID==iid].sort_values('sod').reset_index(drop=True); s=g.sod.values; gap=np.r_[9,np.diff(s)]
        for dr in dirs:
            isg=g[f'{dr}_PDSG_STAT_NM'].isin(GREEN).values
            for k in np.flatnonzero(isg[1:]&~isg[:-1])+1:
                if gap[k]>1.5: continue
                j=k
                while j+1<len(s) and isg[j+1] and s[j+1]-s[j]<=1.5: j+=1
                if j+1<len(s) and s[j+1]-s[j]<=1.5 and s[j+1]-s[k]<5: blips+=1; continue
                out.append((d,iid,dr,s[k]))
T=pd.DataFrame(out,columns=['day','id','dir','tr']); T.to_pickle('T.pkl')
print('real green starts',len(T),' blips removed',blips)
