# Phase from single snapshots: when red (stop-And-Remain), next green starts at t + RMDR/10.
import pandas as pd, numpy as np, sys
TARGET={1179:['ET','WT','NT','ST'],21179:['ET'],915:['SW'],1091:['WT'],3162:['ET','WT']}
days=['1122','1123','1129','1130','1202']
out=[]
for d in days:
    df=pd.read_csv(f'd{d}.csv',encoding='utf-8-sig',low_memory=False)
    t=pd.to_datetime(df.TRSM_UTC_TIME,unit='ms',utc=True).dt.tz_convert('Asia/Seoul')
    sod=t.dt.hour*3600+t.dt.minute*60+t.dt.second+t.dt.microsecond/1e6
    for iid,dirs in TARGET.items():
        m=df.ITST_ID==iid
        for dr in dirs:
            st=df.loc[m,f'{dr}_PDSG_STAT_NM']; rm=df.loc[m,f'{dr}_PDSG_RMDR_CS']
            ok=(st=='stop-And-Remain')&rm.notna()&(rm<3000)
            gs=sod[m][ok]+rm[ok]/10
            for g in gs: out.append((d,iid,dr,g))
o=pd.DataFrame(out,columns=['day','id','dir','gs']); o['hour']=(o.gs//3600).astype(int)
def best(gs):
    res=[]
    for c in (150,160):
        ph=gs%c; ref=ph.iloc[0]; diff=((ph-ref+c/2)%c)-c/2; med=np.median(diff)
        res.append((np.percentile(np.abs(diff-med),90),c,(ref+med)%c))
    return min(res)
rows=[]
for (iid,dr,h,d),g in o.groupby(['id','dir','hour','day']):
    if len(g)<5: continue
    sp,c,ph=best(g.gs); rows.append(dict(id=iid,dir=dr,hour=h,day=d,n=len(g),cycle=c,phase=round(ph,1),spread=round(sp,1)))
r=pd.DataFrame(rows); r.to_csv('snap_phase.csv',index=False)
pd.set_option('display.width',250); pd.set_option('display.max_rows',500)
p=r.pivot_table(index=['id','dir','hour'],columns='day',values=['cycle','phase'],aggfunc='first')
print(p.to_string())
