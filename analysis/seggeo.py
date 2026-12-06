import sys,json; sys.path.insert(0,'/home/user/simchicago/analysis')
from load import *
from simchi.transit import stop_time as W
from simchi.transit.interp import cumulative
from simchi.data.cds import load_cds
fr=load_cds().frame
stops={s['id']:(s['x'],s['z']) for s in json.load(open('data/transit/stops.json'))}
shapes=W.representative_shapes(); segs=W.segments(shapes,stops,np.zeros((0,2)))
def cut(sh,cum,a,b):
    sh=np.asarray(sh,float); pts=[]
    for s in [a]+[c for c in cum if a<c<b]+[b]:
        i=np.searchsorted(cum,s,side='right')-1; i=min(max(i,0),len(cum)-2); t=(s-cum[i])/(cum[i+1]-cum[i]) if cum[i+1]>cum[i] else 0
        pts.append(sh[i]+t*(sh[i+1]-sh[i]))
    return np.array(pts)
rows=[]
for (r,d),(sh,_) in shapes.items():
    sh=np.asarray(sh,float); cum=cumulative(sh)
    for s in segs[(segs.route==r)&(segs.direction==d)].itertuples():
        p=cut(sh,cum,s.s0,s.s1); lon,lat=fr.to_lonlat(p[:,0],p[:,1])
        rows.append({'route':r,'direction':d,'seg':s.seg,'stops':s.stops,'xz':p.round(1).tolist(),'ll':[[round(a,5),round(b,5)] for a,b in zip(lon,lat)]})
json.dump(rows,open('/home/user/archive/seg_geo.json','w'))
print(len(rows))
