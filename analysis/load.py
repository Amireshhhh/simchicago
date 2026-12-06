import glob, pandas as pd, numpy as np
A='/home/user/archive'
def stats2():
    s=pd.concat([pd.read_csv(f,dtype={'route':str}) for f in sorted(glob.glob(f'{A}/stats2-*.csv.gz'))],ignore_index=True)
    c=s[s.kind=='cell'].copy(); p=s[s.kind=='polls'][['mode','day','hour','date','polls']].copy()
    c=c.drop(columns=['polls']).merge(p,on=['mode','day','hour','date'],how='left')
    c['direction']=c['direction'].astype(int)
    return c,p
import json
CAL=json.load(open('/home/user/simchicago/data/transit/calendar.json'))['dates']
def train_hw():
    fs=sorted(glob.glob(f'{A}/train_station_headways2-*.csv.gz'))
    h=pd.concat([pd.read_csv(f,dtype={'station_id':str}) for f in fs],ignore_index=True)
    h['t']=pd.to_datetime(h.arrival_utc,utc=True).dt.tz_convert('America/Chicago')
    h['date']=h.t.dt.date.astype(str); h['hour']=h.t.dt.hour; h['day']=h.date.map(CAL)
    return h
def service():
    return pd.DataFrame(json.load(open('/home/user/simchicago/data/transit/service.json')))
def traversals():
    fs=sorted(glob.glob(f'{A}/traversals-*.csv.gz'))
    T=pd.concat([pd.read_csv(f,dtype={'route':str}) for f in fs],ignore_index=True)
    T['day']=T.date.map(CAL); return T
