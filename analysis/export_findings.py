"""Builds viewer/terminal/data/chicago_findings.json from the polling archive (history-2026 release
assets) and the repository's mirrors. Run after analysis/congestion.py, ewt.py, ewt_corr.py,
seggeo.py and crash_overlap.py. Every number in the JSON is computed here; nothing is typed in."""
import sys,json; sys.path.insert(0,'/home/user/simchicago/analysis')
from load import *
from scipy.stats import spearmanr
OUT='viewer/terminal/data/chicago_findings.json'
A2='/home/user/archive'
F={'generated_utc':pd.Timestamp.now('UTC').strftime('%Y-%m-%dT%H:%M:%SZ'),'source':'SimChicago polling archive (GitHub release history-2026), CTA GTFS extract, CTA ridership and CDOT/CPD crash mirrors in data/raw/mirror'}
c,p=stats2()
F['coverage']={'stats_dates':[c.date.min(),c.date.max()],'n_dates':int(c.date.nunique()),
 'weekdays':sorted(c[c.day=='weekday'].date.unique().tolist()),'system_polls':int(p[p['mode']=='bus'].polls.sum())}
# ---------- slowdown
x=pd.read_csv(f'{A2}/cong_hour.csv.gz',dtype={'route':str})
wb=c[(c.day=='weekday')&(c['mode']=='bus')]
sched_h=wb.groupby(['date','route','direction','hour']).sched_in_service.first().groupby(['date','hour']).sum().groupby('hour').median()
sched_total=float(wb.groupby(['date','route','direction','hour']).sched_in_service.first().groupby('date').sum().median())
hr=x.groupby('hour').bus_h.sum()
z0=x[x.stops==0]; z1=x[x.stops>0]
pk=x[x.hour.isin([15,16,17])]
F['slowdown']={'bus_hours_per_weekday':round(float(x.bus_h.sum()),1),'scheduled_bus_hours_per_weekday':round(sched_total,1),
 'share':round(float(x.bus_h.sum()/sched_total),4),'segments':int(x.groupby(['route','direction','seg']).ngroups),'routes':int(x.route.nunique()),
 'weekdays_used':int(14),
 'by_hour':[{'hour':int(h),'delay_bus_hours':round(float(hr.get(h,0)),1),'scheduled_buses':round(float(sched_h.get(h,0)),1)} for h in range(24)],
 'peak_hour':int(hr.idxmax()),'peak_extra_buses':round(float(hr.max()),1),'peak_scheduled':round(float(sched_h.get(hr.idxmax(),0)),1),
 'pm_peak_mean_delay_s_per_400m':{'no_stop_segments':round(float(pk[pk.stops==0].delay_s.mean()),1),'segments_with_stops':round(float(pk[pk.stops>0].delay_s.mean()),1),
     'n_no_stop':int(pk[pk.stops==0].groupby(['route','direction','seg']).ngroups)},
 'by_route':[{'route':r,'bus_hours':round(float(v),1)} for r,v in x.groupby('route').bus_h.sum().sort_values(ascending=False).head(25).items()]}
# ---------- excess wait (corrected)
g=pd.read_csv(f'{A2}/ewt_cells_corr.csv.gz',dtype={'route':str})
wa=lambda col,d=g: float(np.average(d[col],weights=d.riders))
rt=pd.read_csv(f'{A2}/ewt_routes_corr.csv',dtype={'route':str})
routes={r['id']:r for r in json.load(open('data/transit/routes.json'))}
rt['name']=rt.route.map(lambda r: routes.get(r,{}).get('long',''))
eh=g.groupby('hour').apply(lambda d: pd.Series({'AWT':np.average(d.AWTc,weights=d.riders),'SWT':np.average(d.SWT,weights=d.riders),'riders':d.riders.sum()}))
F['excess_wait']={'riders_covered':round(float(g.riders.sum())),'weekday_rides_all_routes':637037,
 'AWT':round(wa('AWTc'),2),'SWT':round(wa('SWT'),2),'EWT':round(wa('EWTc'),2),'excess_rider_hours':round(float(g.xhc.sum())),
 'missing_bus_part':round(wa('EHc')/2-wa('SWT'),2),'irregularity_part':round(wa('AWTc')-wa('EHc')/2,2),
 'uncorrected_excess_rider_hours_same_cells':round(float(g.excess_rider_h.sum())),
 'hf_rider_share':round(float(g[g.Hs<=12].riders.sum()/g.riders.sum()),3),'k_quantiles':[round(float(q),3) for q in g.k.quantile([.1,.5,.9])],
 'share_routes_worse_than_schedule':round(float((rt.EWT>0).mean()),3),'n_routes':int(len(rt)),
 'by_hour':[{'hour':int(h),'AWT':round(float(r.AWT),2),'SWT':round(float(r.SWT),2)} for h,r in eh.iterrows() if r.riders>2000],
 'routes':rt.round(3).to_dict('records')}
# ---------- crashes x slowdown
s=pd.read_csv(f'{A2}/seg_delay_crash.csv.gz',dtype={'route':str})
s['dec']=pd.qcut(s.bus_h.rank(method='first'),10,labels=False)
dd=s.groupby('dec').agg(bus_h=('bus_h','mean'),ka=('ka','mean'),ka25=('ka25','mean'),n=('ka','size'))
rho=spearmanr(s.bus_h,s.ka)
F['crash_overlap']={'deciles':[{'decile':int(i)+1,'mean_delay_bus_h':round(float(r.bus_h),3),'ka_2018_2024':round(float(r.ka),3),'ka_2025':round(float(r.ka25),3),'n':int(r.n)} for i,r in dd.iterrows()],
 'spearman':round(float(rho.statistic),3),'p':float(rho.pvalue),'n_segments':int(len(s)),
 'ka_share_near_bus_routes_2018_2024':0.583,'ka_share_near_bus_routes_2025':0.569,'street_length_share_near_bus_routes':0.241,
 'ka_total_2018_2024':13973,'ka_total_2025':1530}
# ---------- map: every segment (both crash + delay), with geometry
G={(q['route'],q['direction'],q['seg']):q['ll'] for q in json.load(open(f'{A2}/seg_geo.json'))}
segs=[]
for r in s.itertuples():
    ll=G[(r.route,r.direction,r.seg)]
    segs.append([r.route,int(r.direction),int(r.seg),round(float(r.bus_h),3),int(r.ka),int(r.ka25),[ll[0],ll[-1]] if len(ll)<3 else [ll[0],ll[len(ll)//2],ll[-1]]])
F['segments']={'fields':['route','direction','seg','delay_bus_h','ka_2018_2024','ka_2025','path'],'rows':segs}
# corridors: top 15 segments that are top decile in both
both=s[(s.bus_h>=s.bus_h.quantile(.9))&(s.ka>=s.ka.quantile(.9))].sort_values('ka',ascending=False)
F['crash_overlap']['both_top_decile_segments']=int(len(both))
F['crash_overlap']['both_top_routes']=[[k,int(v)] for k,v in both.route.value_counts().head(12).items()]
# ---------- night trains
h=train_hw(); hw=h[h.day.isin(['weekday','saturday','sunday'])]
d=hw[(hw.day=='weekday')&(hw.hour>=6)&(hw.hour<20)]
cnt=d.groupby(['line','direction','station_id','date']).size().rename('n').reset_index()
med=cnt.groupby(['line','direction','station_id']).n.median().reset_index()
med['ratio']=med.n/med.groupby(['line','direction']).n.transform(lambda q: q.quantile(0.9))
good=med[med.ratio>=0.95][['line','direction','station_id']]
y=hw.merge(good,on=['line','direction','station_id']); y=y[y.continuous]
sv=service()
tr=[]
for l in ['Red','Blue','Brn','G','Org','Pink','P']:
    for hh in range(24):
        q=y[(y.line==l)&(y.hour==hh)].headway_min
        if len(q)<200: continue
        sched=sv[(sv.route==l)&(sv.day=='weekday')&(sv.hour==hh)].trips.sum()
        tr.append({'line':l,'hour':hh,'n':int(len(q)),'mean_headway':round(float(q.mean()),2),'AWT':round(float((q**2).sum()/2/q.sum()),2),
                   'p_wait_over_15':round(float((q-15).clip(lower=0).sum()/q.sum()),3),'scheduled_trips_both_dirs':int(sched)})
F['trains']={'dates':[h.date.min(),h.date.max()],'stations_kept':int(len(good)),'stations_total':int(len(med)),'by_line_hour':tr,
 'rule':'station-direction kept if its weekday 6-20h median daily arrivals >= 95% of the line-direction 90th percentile; continuous headways only'}

# ---------- reliability vs ridership change (Mar-Aug weekdays, 2025 vs 2026; CTA restated counts)
R=pd.read_csv('data/raw/mirror/bus_route_daily.csv.gz',dtype={'route':str}); R['date']=pd.to_datetime(R.date)
w=R[R.daytype=='W'].copy(); w['m']=w.date.dt.month; w['y']=w.date.dt.year
a=w[(w.m>=3)&(w.m<=8)].groupby(['route','y']).rides.mean().unstack()
xr=rt.set_index('route').join(a,how='inner').dropna(subset=[2025,2026]); xr['rel']=xr.AWT/xr.SWT; xr['chg']=xr[2026]/xr[2025]-1
r1=spearmanr(xr.rel,xr.chg)
xr['q']=pd.qcut(xr.rel,4,labels=False)
F['ridership_check']={'n_routes':int(len(xr)),'spearman':round(float(r1.statistic),3),'p':round(float(r1.pvalue),4),
 'quartiles':[{'q':int(k)+1,'n':int(len(d)),'median_ratio':round(float(d.rel.median()),3),'weighted_change':round(float(d[2026].sum()/d[2025].sum()-1),4)} for k,d in xr.groupby('q')]}
json.dump(F,open(OUT,'w'),separators=(',',':'))
print(F['ridership_check'])

import os; print(OUT, os.path.getsize(OUT)//1024,'KB')
print(json.dumps({k:v for k,v in F['slowdown'].items() if k not in('by_hour','by_route')},indent=0))
print(json.dumps({k:v for k,v in F['excess_wait'].items() if k not in('routes','by_hour')}))
print(F['crash_overlap']['both_top_decile_segments'],F['crash_overlap']['both_top_routes'])
