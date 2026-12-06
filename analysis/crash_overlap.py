import sys,json; sys.path.insert(0,'/home/user/simchicago/analysis')
from load import *
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree
from simchi.data.cds import load_cds
from scipy.stats import spearmanr
fr=load_cds().frame
G=json.load(open('/home/user/archive/seg_geo.json'))
S=pd.read_csv('reports/safety/sites.csv.gz')
print('sites',len(S),'KA 2018-2024 at sites',S.ka_train.sum(),'KA 2025',S.ka_2025.sum())
sx,sz=fr.from_lonlat(S.lon.values,S.lat.values)
pts=[Point(a,b) for a,b in zip(sx,sz)]; tree=STRtree(pts)
x=pd.read_csv('/home/user/archive/cong_hour.csv.gz',dtype={'route':str})
seg=x.groupby(['route','direction','seg']).agg(bus_h=('bus_h','sum'),pk=('delay_s','max')).reset_index()
geo={(g['route'],g['direction'],g['seg']):g for g in G}
# street-level: union both directions of a route => use direction 0 only for crash counting per corridor km, but counting each site once per route
ka=[];ka25=[];
for r in seg.itertuples():
    ln=LineString(geo[(r.route,r.direction,r.seg)]['xz'])
    idx=tree.query(ln.buffer(30))
    ka.append(S.ka_train.values[idx].sum()); ka25.append(S.ka_2025.values[idx].sum())
seg['ka']=ka; seg['ka25']=ka25
seg.to_csv('/home/user/archive/seg_delay_crash.csv.gz',index=False)
print(spearmanr(seg.bus_h,seg.ka))
# all bus routes footprint: share of citywide KA crash sites within 30 m of any CTA bus segment (any route)
allseg=[LineString(g['xz']).buffer(30) for g in G]
from shapely.ops import unary_union
U=unary_union(allseg)
inside=np.array([U.contains(p) for p in pts])
print('share of KA (2018-24) at sites within 30m of a CTA bus route segment: %.3f'%(S.ka_train[inside].sum()/S.ka_train.sum()), ' 2025: %.3f'%(S.ka_2025[inside].sum()/S.ka_2025.sum()))
# top-decile delay segments
seg['dec']=pd.qcut(seg.bus_h.rank(method='first'),10,labels=False)
print(seg.groupby('dec').agg(n=('ka','size'),bus_h=('bus_h','sum'),ka_per_seg=('ka','mean'),ka25_per_seg=('ka25','mean')).round(3).to_string())
