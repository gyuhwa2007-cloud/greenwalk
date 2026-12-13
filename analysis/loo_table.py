import json, os, subprocess, sys, tempfile, glob, datetime as dt, numpy as np, pandas as pd
T=pd.read_pickle('T.pkl')
files=sorted(glob.glob('d11*.csv')+glob.glob('d12*.csv'))
DT={0:'weekday',1:'weekday',2:'weekday',3:'weekday',4:'weekday',5:'saturday',6:'sunday'}
res=[]
tmp=os.path.join(tempfile.gettempdir(),f'loo_{os.getpid()}.json')
for f in files:
    d=f[1:5]; train=[x for x in files if x!=f]
    subprocess.run([sys.executable,'build_table.py','signal_table_v1.json',tmp,*train],capture_output=True,check=True)
    tab=json.load(open(tmp,encoding='utf-8'))
    dtp=DT[dt.date(2026,int(d[:2]),int(d[2:])).weekday()]
    for c in tab['crosswalks']:
        for dr,v in c['directions'].items():
            segs=v['schedules'][dtp]
            for tr in T[(T.day==d)&(T.id==c['id'])&(T.dir==dr)].tr:
                s=[x for x in segs if x['from_sec']<=tr<x['to_sec']]
                if not s: res.append((d,dtp,c['id'],dr,'no_info',np.nan,0,'')); continue
                s=s[0]; cy=s['cycle_sec']
                e=((tr-s['phase_sec']+cy/2)%cy)-cy/2
                res.append((d,dtp,c['id'],dr,'pred',e,s['days_seen'],s.get('filled') or ''))
R=pd.DataFrame(res,columns=['day','dtype','id','dir','status','err','days_seen','filled']); R.to_csv('loo_table.csv',index=False)
p=R[(R.status=='pred')&(R.filled=='')]; a=p.err.abs()   # 관측으로 맞춘 구간만 (채운 구간은 아래 따로)
print('truth events',len(R),' predicted',len(p),' no_info',(R.status=='no_info').sum())
def summ(x):
    a=x.err.abs(); return pd.Series(dict(n=len(x),med=round(a.median(),2),w1=round((a<=1).mean()*100,1),w2=round((a<=2).mean()*100,1),w5=round((a<=5).mean()*100,1)))
print(p.groupby(['dtype','id']).apply(summ).to_string())
pf=R[(R.status=='pred')&(R.filled!='')]
print('\nfilled (추정) segments:'); print(pf.groupby(['filled','dtype']).apply(summ).to_string() if len(pf) else 'none')
print('\nby support (days_seen in training):'); print(p.assign(sup=np.where(p.days_seen>=2,'>=2 days','1 day')).groupby(['sup']).apply(summ).to_string())
big=p[(a>2)&p.id.isin([1179,21179,3162])]
print('\nmain-crosswalk misses >2s:'); print(big.assign(h=0).groupby(['day','id','dir']).size().to_string() if len(big) else 'none')
