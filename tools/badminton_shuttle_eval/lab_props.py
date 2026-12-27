"""Write a verify-proposal list from tracklet ids: python -I lab_props.py <labdir> <wi> <out.json> <id> [id ...]"""
import json, sys
od, wi, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
tr = {t['id']: t for t in json.load(open(f'{od}/tracks_{wi}.json'))}
L = []
for i in map(int, sys.argv[4:]):
    L += [[int(f), xy] for f, xy in sorted(tr[i]['pts'].items(), key=lambda kv: int(kv[0]))]
json.dump(L, open(out, 'w')); print(len(L))
