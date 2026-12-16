import json,re,sys
ours=json.load(open(sys.argv[1]))
for o in ours: o['text']=re.sub(r'\[(?:[^|\]]*\|)?([^\]]*)\]',r'\1',o['text'])
L=[l.strip() for l in open(sys.argv[2]) if l.strip()]
rows=[];sec=None
for i,l in enumerate(L):
    if l in('PREFIXES','SUFFIXES'): sec=l
    if i+5<len(L) and all(re.fullmatch(r'\d+( \(\d+\))?',L[i+k]) for k in (1,2,3)) and L[i+4].endswith('%') and L[i+5].endswith('%'):
        rows.append(dict(sec=sec,name=re.sub(r'\(?-?\d+(\.\d+)?(--?\d+(\.\d+)?)?\)?','#',l),tiers=int(L[i+1].split()[0]),w=int(L[i+3].split()[0])))
rows=[r for r in rows if r['w']>1]
used=set(); nd=0
for r in rows:
    aff='prefix' if r['sec']=='PREFIXES' else 'suffix'
    c=[o for o in ours if o['affix']==aff and r['name'].startswith(o['text'])]
    c.sort(key=lambda o:-len(o['text']))
    c=[o for o in c if id(o) not in used] or c
    if not c: print('NO MATCH', r); continue
    o=c[0]; used.add(id(o))
    d=(o['tiers'],o['w'])!=(r['tiers'],r['w']); nd+=d
    print(f"{aff[:3]} {o['text'][:55]:55} CoE {r['tiers']:>2}t {r['w']:>6}  ours {o['tiers']:>2}t {o['w']:>6} {o['st']}{'  <-- DIFF' if d else ''}")
for o in ours:
    if id(o) not in used: print('ONLY OURS', o['affix'],o['text'],o['tiers'],o['w'],o['st'])
print('rows',len(rows),'diffs',nd)
