import sys; sys.path.insert(0,'/home/user/simchicago/analysis')
from load import *
c,p=stats2()
w=c[(c.day=='weekday')&(c['mode']=='bus')].copy()
# W2 eligibility: cells with system-poll coverage >=0.5 per date-hour (polls/60), headways from >=4 dates, >=30 headways
w=w[w.polls/60>=0.5]
key=['route','direction','hour']
g=w.groupby(key).agg(h_n=('h_n','sum'),h_sum=('h_sum','sum'),h_sumsq=('h_sumsq','sum'),nb=('n_bunch','sum'),ng=('n_gap','sum'),
    trips=('sched_trips','mean'),dates=('h_n',lambda s:(s>0).sum())).reset_index()
g=g[(g.h_n>=30)&(g.dates>=4)&(g.trips>0)]
g['EH']=g.h_sum/g.h_n; g['Hs']=60/g.trips
g['AWT']=g.h_sumsq/(2*g.h_sum); g['SWT']=g.Hs/2; g['EWT']=g.AWT-g.SWT
g['cv']=np.sqrt((g.h_sumsq/g.h_n-g.EH**2).clip(lower=0))/g.EH
# ridership: weekday mean rides per route, Mar-Aug 2026 (latest in mirror)
R=pd.read_csv('data/raw/mirror/bus_route_daily.csv.gz',dtype={'route':str}); R['date']=pd.to_datetime(R.date)
rw=R[(R.daytype=='W')&(R.date>='2026-03-01')].groupby('route').rides.mean()
sv=service(); sv=sv[sv.day=='weekday']
tr=sv.groupby(['route','direction','hour']).trips.sum().reset_index()
tot=tr.groupby('route').trips.sum().rename('rt')
g=g.merge(tr.rename(columns={'trips':'trips_sched'}),on=key,how='left').merge(tot,on='route')
g['riders']=g.route.map(rw)*g.trips_sched/g.rt     # boardings in this route-dir-hour, assumed proportional to scheduled trips
g['excess_rider_h']=g.riders*g.EWT/60
g.to_csv('/home/user/archive/ewt_cells.csv.gz',index=False)
print('cells',len(g),'routes',g.route.nunique())
print('rides covered by eligible cells / all weekday rides:', g.riders.sum()/rw.sum(), rw.sum())
print('weighted mean AWT %.2f SWT %.2f EWT %.2f min'%tuple(np.average(g[k],weights=g.riders) for k in ['AWT','SWT','EWT']))
print('total excess rider-hours per weekday', g.excess_rider_h.sum(), ' total waiting rider-hours', (g.riders*g.AWT/60).sum())
print('share of cells with EWT>0', (g.EWT>0).mean())
rt=g.groupby('route').apply(lambda d: pd.Series({'riders':d.riders.sum(),'EWT':np.average(d.EWT,weights=d.riders),'AWT':np.average(d.AWT,weights=d.riders),'SWT':np.average(d.SWT,weights=d.riders),'xh':d.excess_rider_h.sum(),'bunch':d.nb.sum()/d.h_n.sum(),'gap':d.ng.sum()/d.h_n.sum()})).sort_values('xh',ascending=False)
rt.to_csv('/home/user/archive/ewt_routes.csv')
print(rt.head(25).round(2).to_string())
print(rt.sort_values('EWT',ascending=False).head(10).round(2).to_string())
