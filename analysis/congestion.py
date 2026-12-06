import sys, json; sys.path.insert(0,'/home/user/simchicago/analysis')
from load import *
from simchi.transit import stop_time as W
from simchi.transit.interp import cumulative
T=traversals()
# Chicago service date: rows with Chicago hour >= 18 in UTC-date file D belong to Chicago date D-1
d=pd.to_datetime(T.date); T['cdate']=np.where(T.hour>=18,(d-pd.Timedelta(days=1)).dt.strftime('%Y-%m-%d'),T.date)
T['day']=T.cdate.map(CAL)
wk=T[T.day=='weekday']
stops={s['id']:(s['x'],s['z']) for s in json.load(open('data/transit/stops.json'))}
shapes=W.representative_shapes()
segs=W.segments(shapes,stops,np.zeros((0,2)))
key=['route','direction','seg']
ref=wk[(wk.hour>=20)|(wk.hour<6)].groupby(key).run_time_s.agg(ref='median',nref='size').reset_index()
hr=wk.groupby(key+['hour']).run_time_s.agg(med='median',n='size',ndays=lambda x: 0).reset_index()
nd=wk.groupby(key+['hour']).cdate.nunique().rename('ndays').reset_index()
hr=hr.drop(columns='ndays').merge(nd,on=key+['hour'])
sv=service(); sv=sv[sv.day=='weekday'][['route','direction','hour','trips']]
x=hr.merge(ref,on=key).merge(sv,on=['route','direction','hour'],how='left').merge(segs,on=key)
x['trips']=x.trips.fillna(0)
ok=(x.nref>=20)&(x.n>=20)&(x.ndays>=5)
x=x[ok]
x['delay_s']=(x.med-x.ref)
x['bus_h']=x.trips*x.delay_s.clip(lower=0)/3600
x.to_parquet('/home/user/archive/cong_hour.parquet') if False else x.to_csv('/home/user/archive/cong_hour.csv.gz',index=False)
print('weekdays', wk.cdate.nunique(), sorted(wk.cdate.unique()))
print('segments with ref', len(ref), 'segment-hours kept', len(x))
print('total bus-hours of delay per weekday vs evening reference:', x.bus_h.sum())
seg=x.groupby(key+['s0','s1','stops']).agg(bus_h=('bus_h','sum'),ref=('ref','first'),pk=('med',lambda m: m.max())).reset_index()
print(seg.sort_values('bus_h',ascending=False).head(25).to_string())
