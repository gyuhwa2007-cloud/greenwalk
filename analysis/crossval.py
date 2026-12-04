import pandas as pd, numpy as np
TARGET={1179:['ET','WT','NT','ST'],21179:['ET'],915:['SW'],1091:['WT'],3162:['ET','WT']}
GREEN={'protected-Movement-Allowed','permissive-Movement-Allowed','permissive-clearance'}
DAYS=['1114','1115','1120','1121','1122','1123','1126','1127','1128','1129','1130','1201','1202']
snap=[];truth=[];bias=[]
for d in DAYS:
    df=pd.read_csv(f'd{d}.csv',encoding='utf-8-sig',low_memory=False)
    df['t']=pd.to_datetime(df.TRSM_UTC_TIME,unit='ms',utc=True).dt.tz_convert('Asia/Seoul')
    df['sod']=df.t.dt.hour*3600+df.t.dt.minute*60+df.t.dt.second+df.t.dt.microsecond/1e6
    for iid,dirs in TARGET.items():
        g=df[df.ITST_ID==iid].sort_values('sod').reset_index(drop=True)
        gap=g.sod.diff().values
        for dr in dirs:
            st=g[f'{dr}_PDSG_STAT_NM'].fillna(''); rm=g[f'{dr}_PDSG_RMDR_CS']
            red=(st=='stop-And-Remain')&rm.notna()&(rm<3000)
            for s0,gs in zip(g.sod[red],g.sod[red]+rm[red]/10): snap.append((d,iid,dr,s0,gs))
            isg=st.isin(GREEN).values
            idx=np.flatnonzero(isg[1:]&~isg[:-1])+1
            for k in idx:
                if gap[k]<=1.5:  # previous sample <=1.5s before -> transition time known within ~1s
                    tr=g.sod[k]; truth.append((d,iid,dr,tr))
                    # bias check: last red snapshot before it
                    prev=g.iloc[max(0,k-1)]
                    if red.iloc[k-1]: bias.append((d,iid,prev.sod+prev[f'{dr}_PDSG_RMDR_CS']/10-tr))
S=pd.DataFrame(snap,columns=['day','id','dir','sod','gs']); T=pd.DataFrame(truth,columns=['day','id','dir','tr'])
B=pd.DataFrame(bias,columns=['day','id','err'])
print('== remaining-time bias (pred - actual green), by day')
print(B.groupby('day').err.describe()[['count','mean','50%']].round(2).to_string())
S.to_pickle('S.pkl'); T.to_pickle('T.pkl')
