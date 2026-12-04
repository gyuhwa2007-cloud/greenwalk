import pandas as pd, numpy as np
S=pd.read_pickle('S.pkl'); T=pd.read_pickle('T.pkl')
WEEK=['1120','1123','1126','1127','1130','1201','1202']; SUN=['1115','1122','1129']; SAT=['1114','1121','1128']
WIN=15*60
def predict(train, tr):
    nb=train[(train.sod>tr-WIN)&(train.sod<tr+WIN)]
    if len(nb)<5: return None
    u=np.sort(nb.gs.values)
    if 1+np.sum(np.diff(u)>3)<3: return None
    best=None
    for c in (150,160):
        ph=nb.gs%c; ref=ph.iloc[0]; diff=((ph-ref+c/2)%c)-c/2; med=np.median(diff)
        sp=np.percentile(np.abs(diff-med),90)
        if best is None or sp<best[0]: best=(sp,c,(ref+med)%c)
    sp,c,ph=best
    if sp>2: return ('irregular',sp)
    e=((tr-ph+c/2)%c)-c/2
    return ('ok',e)
res=[]
for group,name in ((WEEK,'weekday'),(SUN,'sunday'),(SAT,'saturday')):
    for d in group:
        others=[x for x in group if x!=d]
        for (iid,dr),tt in T[T.day==d].groupby(['id','dir']):
            train=S[(S.day.isin(others))&(S.id==iid)&(S.dir==dr)]
            for tr in tt.tr:
                p=predict(train,tr)
                res.append(dict(group=name,day=d,id=iid,dir=dr,hour=int(tr//3600),
                    status='no_data' if p is None else p[0], err=np.nan if p is None or p[0]!='ok' else round(p[1]-0.7,2)))
R=pd.DataFrame(res); R.to_csv('crossval.csv',index=False)
print(R.groupby(['group','status']).size().to_string())
ok=R[R.status=='ok']
def summ(x):
    a=x.err.abs(); return pd.Series(dict(n=len(x),median_abs=a.median(),within1=(a<=1).mean()*100,within2=(a<=2).mean()*100,within5=(a<=5).mean()*100,worst=a.max()))
print('\n== out-of-sample error (predicted from OTHER days, vs actual green start), seconds')
print(ok.groupby('group').apply(summ).round(1).to_string())
print(ok.groupby(['group','id','dir']).apply(summ).round(1).to_string())
bad=ok[ok.err.abs()>2]
print('\n== misses >2s by group/id/dir/hour'); print(bad.groupby(['group','id','dir','hour']).size().to_string())
print('\n== irregular by id/dir/hour'); print(R[R.status=='irregular'].groupby(['group','id','dir','hour']).size().to_string())
