"""Ontario Trail Network extract. Keep public geometry and labels only."""
from collections import defaultdict
from gzip import compress
from hashlib import sha256
from itertools import pairwise
import json
from math import cos, radians
from pathlib import Path
import sys

from field_archive import encode, tile_id, write
from regions import project
from roads import clip, chains, SIDE
from terrain import field, coordinate

ROOT = Path(__file__).resolve().parents[2]
ZOOM = 10
PIN = '58b237fd48a3bb70fa87503177bd6273e6dc6aeb0522924b94f2f4cb95d4a531'
SOURCE = 'https://data.ontario.ca/en/dataset/ontario-trail-network'
VIA = 'https://github.com/acnice1/OntarioTrails/blob/ad0cfa452322058a8286978afcef022f920a9012/data/OTN.geojson'
LICENSE = 'https://www.ontario.ca/page/open-government-licence-ontario'
CREDIT = 'Contains information licensed under the Open Government Licence – Ontario.'


def simplify(path, metres=2.5):
    """Keep endpoints, loops and turns over the reference layer tolerance."""
    if not path:
        return []
    coords = []
    for x, y in path:
        if not (-95.35 <= x <= -74.2 and 41.55 <= y <= 57):
            raise ValueError('Point outside the Ontario reference extent')
        if not coords or coords[-1] != [x,y]:
            coords.append([x,y])
    if len(coords) < 2:
        return []
    scale = cos(radians(coords[0][1]))
    error = (metres/111195)**2
    keep = {0, len(coords)-1}
    ranges = [(0,len(coords)-1)]
    while ranges:
        a, b = ranges.pop()
        ax, ay = coords[a]
        bx, by = coords[b]
        dx, dy = (bx-ax)*scale, by-ay
        denom = dx*dx + dy*dy or 1
        worst, cut = error, 0
        for i in range(a+1,b):
            x, y = coords[i]
            px, py = (x-ax)*scale, y-ay
            t = max(0,min(1,(dx*px+dy*py)/denom))
            delta = (px-t*dx)**2 + (py-t*dy)**2
            if delta > worst:
                worst, cut = delta, i
        if cut:
            keep.add(cut)
            ranges.extend([(a,cut),(cut,b)])
    reduced = [coords[i] for i in sorted(keep)]
    return coords if len(reduced)<4 and coords[0]==coords[-1] else reduced


def bounds(paths):
    xs, ys = zip(*(p for line in paths for p in line))
    return [min(xs), min(ys), max(xs), max(ys)]


def extract(row):
    g, prop = row['geometry'], row['properties']
    if g['type'] not in ('LineString','MultiLineString'):
        raise ValueError('Expected a line or multi-line feature')
    lines = g['coordinates'] if g['type']=='MultiLineString' else [g['coordinates']]
    paths = [path for line in lines if (path := simplify(line))]
    if not paths:
        return None
    name = ' '.join(prop['TRAIL_NAME'].split())
    if not (0<len(name)<=100):
        raise ValueError('Missing or unrecognized trail label')
    uses = prop['TRAIL_USE'].split(', ')
    kind = ('paddling' if 'Paddling' in uses else 'portage' if 'Portage' in uses else
            'on-road' if prop['ON_ROAD_FLG']=='Yes' else 'trail')
    return {'type':'Feature','properties':{'kind':kind,'name':name},'bbox':bounds(paths),
            'geometry':{'type':'MultiLineString','coordinates':paths}}


def collect(rows):
    groups = defaultdict(lambda: defaultdict(set))
    index = []
    scale = (2**(ZOOM-9))*SIDE
    for record,row in enumerate(rows,1):
        feature = extract(row)
        if feature is None:
            continue
        p = feature['properties']
        label = p['name'],p['kind'],record
        counts = 0
        for line in feature['geometry']['coordinates']:
            pts = ((round(x*scale),round(y*scale)) for x,y in (project(*pt) for pt in line))
            for a,b in pairwise(pts):
                if a == b:
                    continue
                for i in range(min(a[0],b[0])//SIDE,max(a[0],b[0])//SIDE+1):
                    for j in range(min(a[1],b[1])//SIDE,max(a[1],b[1])//SIDE+1):
                        part = clip(a,b,i*SIDE,j*SIDE,SIDE)
                        if part and part[0]!=part[1]:
                            groups[ZOOM,i,j][label].add(tuple(sorted(part)))
                            counts += 1
        if counts:
            line = max(feature['geometry']['coordinates'],key=len)
            index.append([*label,*line[len(line)//2],*feature['bbox']])
    return groups, sorted(index)


def labelled_tile(items, name):
    layer = bytearray(b'\x78\x02'+field(1,name))
    values = {}
    for (name,kind,record), edges in sorted(items.items()):
        tags = encode(0)+encode(values.setdefault(name,len(values)))+encode(1)+encode(values.setdefault(kind,len(values)))
        commands = bytearray()
        x = y = 0
        for path in chains(edges):
            for i,(u,v) in enumerate(path):
                if i == 0:
                    commands.extend(encode(9))
                elif i == 1:
                    commands.extend(encode((len(path)-1)*8+2))
                commands.extend(coordinate(u-x))
                commands.extend(coordinate(v-y))
                x,y = u,v
        layer.extend(field(2, b'\x08'+encode(record)+field(2,tags)+b'\x18\x02'+field(4,commands)))
    layer.extend(field(3,b'name')+field(3,b'kind'))
    for value in values:
        layer.extend(field(4,field(1,value.encode())))
    return compress(field(3,layer+b'\x28'+encode(SIDE)),mtime=0)


def trail_tile(items):
    return labelled_tile(items,b'trail')


def build(path):
    data = path.read_bytes().replace(b'\r\n',b'\n')
    if sha256(data).hexdigest()!=PIN:
        raise ValueError('Use the pinned Ontario Trail Network extract at '+VIA)
    rows = json.loads(data)['features']
    groups,index = collect(rows)
    extent = bounds([[f[5:7],f[7:]] for f in index])
    info = dict(credit=CREDIT,url=SOURCE,via=VIA,license=LICENSE,bounds=extent,features=len(index),
                zoom=ZOOM,cells=len(groups))
    metadata = {**info,'name':'Ontario Trail Network · reference only','trails':index,
                'vector_layers':[{'id':'trail','fields':{'name':'String','kind':'String'},
                                  'minzoom':ZOOM,'maxzoom':ZOOM}]}
    target = ROOT/'public/utilities/ontario-outdoors/reference/trails.pmtiles'
    keys = sorted(groups,key=lambda p:tile_id(*p))
    write(target,extent,metadata,((key,trail_tile(groups[key])) for key in keys))
    info.update(bytes=target.stat().st_size,sha256=sha256(target.read_bytes()).hexdigest())
    (ROOT/'src/utilities/ontario-outdoors/trails.json').write_bytes((json.dumps(info,ensure_ascii=False,indent=2)+'\n').encode())
    print(f'{len(index)} of {len(rows)} trail records, {len(groups)} cells, {info["bytes"]:,} bytes')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Specify the local OTN.geojson from '+VIA)
    build(Path(sys.argv[1]))
