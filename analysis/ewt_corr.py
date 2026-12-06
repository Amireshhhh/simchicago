import sys; sys.path.insert(0,'/home/user/simchicago/analysis')
from load import *
x=pd.read_csv('/home/user/archive/cong_hour.csv.gz',dtype={'route':str})   # weekday median run time per route-dir-seg-hour
x['v']=x['length']/x['med']; x['w']=x['med']                                # time-weighted
def kf(d):
    Ev=np.average(d.v,weights=d.w); Ev2=np.average(d.v**2,weights=d.w)
    # time-weighted median speed
    o=np.argsort(d.v.values); cw=np.cumsum(d.w.values[o]); vmed=d.v.values[o][np.searchsorted(cw,cw[-1]/2)]
    return pd.Series({'k':Ev2/Ev/vmed,'kmean':Ev/vmed,'nseg':len(d)})
K=x.groupby(['route','direction','hour']).apply(kf).reset_index()
K=K[K.nseg>=5]
g=pd.read_csv('/home/user/archive/ewt_cells.csv.gz',dtype={'route':str})
g=g.merge(K,on=['route','direction','hour'],how='inner')
g['AWTc']=g.AWT/g.k; g['EHc']=g.EH/g.kmean; g['EWTc']=g.AWTc-g.SWT
g['xhc']=g.riders*g.EWTc/60
g.to_csv('/home/user/archive/ewt_cells_corr.csv.gz',index=False)
print('cells',len(g),'rider share kept',g.riders.sum()/637037)
print('k quantiles',g.k.quantile([.1,.5,.9]).round(3).tolist())
wa=lambda c,d=g: np.average(d[c],weights=d.riders)
print('corrected: AWT %.2f SWT %.2f EWT %.2f ; excess rider-h/weekday %.0f (uncorrected same cells %.0f)'%(wa('AWTc'),wa('SWT'),wa('EWTc'),g.xhc.sum(),g.excess_rider_h.sum()))
hf=g[g.Hs<=12]; print('HF: AWT %.2f SWT %.2f EWT %.2f xh %.0f rider share %.2f'%(wa('AWTc',hf),wa('SWT',hf),wa('EWTc',hf),hf.xhc.sum(),hf.riders.sum()/g.riders.sum()))
print('missing-bus part %.2f  irregularity part %.2f'%(wa('EHc')/2-wa('SWT'), wa('AWTc')-wa('EHc')/2))
rt=g.groupby('route').apply(lambda d: pd.Series({'riders':d.riders.sum(),'k':np.average(d.k,weights=d.riders),'EWT':np.average(d.EWTc,weights=d.riders),'AWT':np.average(d.AWTc,weights=d.riders),'SWT':np.average(d.SWT,weights=d.riders),'xh':d.xhc.sum()})).sort_values('xh',ascending=False)
rt.to_csv('/home/user/archive/ewt_routes_corr.csv')
print(rt.head(20).round(2).to_string())
print('share of routes EWT>0', (rt.EWT>0).mean(), 'n',len(rt))
