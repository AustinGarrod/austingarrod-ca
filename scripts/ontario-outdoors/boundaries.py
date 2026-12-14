"""Build same-origin GeoJSON from Ontario GeoHub, SHP ZIPs, or EPSG:4326 GeoJSON.

python scripts/ontario-outdoors/boundaries.py fmz=FISHZONE.zip wmu=WILDADMU.zip
python scripts/ontario-outdoors/boundaries.py --download fmz wmu municipality upper park federal reserve authority municipal-park
"""
from datetime import datetime, timezone, date
from hashlib import sha256
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.parse import urlencode
import argparse
import json
import math
import re
import unicodedata

from import_fishing import DEFAULT_DATA, CREDIT, write
from shape import read_polygons

BASE = 'https://ws.lioservices.lrc.gov.on.ca/arcgis2/rest/services/LIO_OPEN_DATA/LIO_Open'
LAYERS = {'fmz': (7, 14), 'wmu': (5, 5), 'municipality': (3, 14), 'upper': (3, 13),
          'park': (3, 4), 'federal': (3, 10), 'reserve': (3, 2), 'authority': (3, 11),
          'municipal-park': (3, 3), 'preserve': (5, 7)}
SOURCES = {k: f'{BASE}{group:02}/MapServer/{layer}' for k, (group, layer) in LAYERS.items()}


def query(kind, params):
    url = SOURCES[kind] + '/query?' + urlencode(params)
    with urlopen(Request(url, headers={'User-Agent': 'Ontario-Outdoors/catalogue-builder'}), timeout=120) as response:
        obj = json.load(response)
    if 'error' in obj or obj.get('exceededTransferLimit') or obj.get('properties', {}).get('exceededTransferLimit'):
        raise ValueError(f'Incomplete response from {kind}. Use the complete GeoHub shapefile ZIP.')
    return obj


def download(kind):
    # Keyset batches avoid transfer-limit truncation and paging races.
    ids = sorted(query(kind, {'where':'1=1', 'returnIdsOnly':'true', 'f':'json'})['objectIds'])
    if not ids or len(set(ids)) != len(ids):
        raise ValueError('Unexpected object ID inventory')
    for start in range(0, len(ids), 15):
        batch = ids[start:start+15]
        data = query(kind, {'objectIds':','.join(map(str, batch)), 'outFields':'*',
                            'outSR':4326, 'returnGeometry':'true', 'f':'geojson'})
        if sorted(v['properties']['OBJECTID'] for v in data['features']) != batch:
            raise ValueError(f'Incomplete {kind} response at {start}')
        yield from data['features']


def slug(text):
    return re.sub('[^a-z0-9]+', '-', unicodedata.normalize('NFKD', text).encode('ascii', 'ignore').decode().lower()).strip('-')


def identify(kind, values, field=None):
    values = {k.upper(): str(v).strip() for k, v in values.items() if v is not None}
    if field:
        columns = [field.upper()]
    elif kind == 'fmz':
        columns = ['FISHERIES_MANAGEMENT_ZONE_ID','FISHERIES_','FISHERIES','FMZ_ID','FMZ','FISH_ZONE','FISH_ZONE_','FISH_ZONE_ID','ZONE_ID','ZONE','FISHZONE','FISH_MGMT_','FISH_MGT_Z']
    elif kind in ('upper', 'municipality'):
        columns = ['MUNICIPAL_NAME','MUNICIPAL_','MUNIC_NAME','MUNICIPAL','OFFICIAL_NAME','OFFICIAL_N','NAME']
    else:
        columns = ['OFFICIAL_NAME','OFFICIAL_N','WMU','WMU_NAME','COMMON_SHORT_NAME','COMMON_NAME','PARK_NAME','NAME','LABEL','LEGAL_NAME']
    raw = next((values[k] for k in columns if values.get(k)), None)
    if not raw:
        raise ValueError(f'No name column for {kind} in {list(values)}. Supply --field {kind}=COLUMN.')
    if kind in ('fmz', 'wmu'):
        if kind == 'wmu':
            raw = re.sub(r'([A-E])[- ]([1-3])$', r'\1\2', raw.upper())
        match = re.fullmatch(r'(?:WMU|FMZ|WILDLIFE MANAGEMENT UNIT|FISHERIES MANAGEMENT ZONE)?[ #.-]*0*(\d{1,2})([A-E]?[1-3]?)(?:\.0+)?', raw.upper())
        if not match or not 1 <= int(match[1]) <= (20 if kind=='fmz' else 95) or (kind=='fmz' and match[2]):
            raise ValueError(f'Unrecognised {kind} name {raw}')
        return str(int(match[1])) + match[2], raw
    return slug(raw), raw


def interior(polygons):
    """Place labels on a broad interior span. Never average concave ring vertices or land in holes."""
    def area(p):
        return abs(sum(x*v-u*y for (x,y),(u,v) in zip(p[0],p[0][1:])))
    polygon = max(polygons,key=area)
    ys = [p[1] for p in polygon[0]]
    bottom, top = min(ys),max(ys)
    middle = (top+bottom)/2
    scale = math.cos(math.radians(middle))
    candidates = []
    for j in range(1,24):
        y = bottom+(top-bottom)*j/24
        xs = []
        for path in polygon:
            for (a,b),(c,d) in zip(path,path[1:]):
                if (b>y)!=(d>y):
                    xs.append(a+(c-a)*(y-b)/(d-b))
        xs.sort()
        for left,right in zip(xs[::2],xs[1::2]):
            if right > left:
                width = (right-left)*scale
                score = width*(1-0.75*abs(y-middle)/(top-bottom))
                candidates.append((score,left,right,y))
    if not candidates:
        raise ValueError('No interior label point')
    _,left,right,y = max(candidates)
    return [round((left+right)/2,7),round(y,7)]


def feature(kind, raw, field=None, authority_ids=None):
    geometry, props = raw['geometry'], raw['properties']
    code, name = identify(kind, props, field)
    if not geometry or geometry['type'] not in ('Polygon','MultiPolygon'):
        raise ValueError(f'Expected polygons for {name}')
    polygons = geometry['coordinates'] if geometry['type']=='MultiPolygon' else [geometry['coordinates']]
    bounds = [180,90,-180,-90]
    if not polygons or any(not polygon for polygon in polygons):
        raise ValueError(f'Empty geometry in {name}')
    for polygon in polygons:
        for ring in polygon:
            if len(ring) < 4 or ring[0][:2] != ring[-1][:2]:
                raise ValueError(f'Bad ring in {name}')
            for i, point in enumerate(ring):
                x,y = point[:2]
                if not (-97 < x < -73 and 41 < y < 58):
                    raise ValueError(f'Unexpected coordinates for {name}. Export WGS 84 GeoJSON.')
                bounds[0], bounds[1] = min(bounds[0], x), min(bounds[1], y)
                bounds[2], bounds[3] = max(bounds[2], x), max(bounds[3], y)
                ring[i] = [round(x, 7), round(y, 7)]
    external = props.get('OGF_ID', props.get('OBJECTID', code))
    identifier = f'{kind}:{code}'
    result = {'kind':kind, 'code':code, 'name':name, 'key':str(external)}
    # A planning pin must fall on the actual feature, including for named
    # conservation properties and parks without a published visitor point.
    result['label'] = interior(polygons)
    if authority_ids and kind not in ('wmu','fmz'):
        link = authority_ids.get(f'{kind}:{external}') or authority_ids.get(identifier)
        if link:
            result['authority'] = link
    accuracy = props.get('LOCATION_ACCURACY', props.get('LOCATION_A'))
    if accuracy:
        result['accuracy'] = str(accuracy)[:90]
    return {'type':'Feature', 'properties':result, 'bbox':bounds,
            'geometry':{'type':'MultiPolygon','coordinates':polygons}}


def read_features(path, member):
    if path.suffix.lower() == '.zip':
        return read_polygons(path, member)
    obj = json.loads(path.read_text(encoding='utf-8-sig'))
    if obj.get('type') != 'FeatureCollection':
        raise ValueError('Expected a WGS84 GeoJSON FeatureCollection')
    return obj['features']


def mapping(data, crosswalk):
    result = {}
    if not (data / 'authorities.json').is_file():
        return result
    entries = json.loads((data / 'authorities.json').read_text(encoding='utf8'))
    for row in entries:
        kind, name = row['kind'], row['name']
        official = re.sub(r'^(.+), ([^,]+ of)$', r'\2 \1', name)
        for label in {name, official, name.replace(' Provincial Park',''), name.split(', ')[0]}:
            key = kind+':'+slug(label)
            if key in result and result[key] != row['id']:
                result[key] = None
            else:
                result[key] = row['id']
    if crosswalk:
        custom = json.loads(crosswalk.read_text(encoding='utf8'))
        if set(custom.values()) - {r['id'] for r in entries}:
            raise ValueError('Crosswalk references an unknown authority')
        result.update(custom)
    return result


def build(kind, raw, field, authority_ids, out, digest=None, *, provenance=None):
    features = [feature(kind, f, field, authority_ids) for f in raw]
    if not features:
        raise ValueError(f'No features for {kind}')
    codes = sorted({f['properties']['code'] for f in features})
    if kind == 'fmz' and set(codes) != {str(i) for i in range(1,21)}:
        raise ValueError('All twenty FMZ codes are required. No partial maps.')
    if kind == 'wmu':
        required = set(json.loads((out/'hunting.json').read_text(encoding='utf8'))['units'])
        if required != set(codes):
            raise ValueError(f'WMU codes differ from O. Reg. 663/98 Schedule 1: {sorted(required ^ set(codes))}')
    unmatched = [] if kind in ('fmz','wmu') else sorted({f['properties']['name'] for f in features if 'authority' not in f['properties']})
    details = provenance or {}
    url = details.get('url') or SOURCES[kind]
    if details.get('marginMetres'):
        for f in features:
            f['properties']['marginMetres'] = details['marginMetres']
    payload = {'type':'FeatureCollection','features':features, 'source':url, 'credit':details.get('credit', CREDIT)}
    file = 'boundaries/'+kind+'.geojson'
    write(out / file, payload)
    info = {'file':file, 'kind':kind, 'features':len(features), 'codes':len(codes),
            'url':url, 'inputSha256':digest, 'unmatched':unmatched, **details,
            'sha256':sha256((out/file).read_bytes()).hexdigest()}
    print(kind, len(features), 'features,', len(codes), 'codes,', len(unmatched), 'unmatched names')
    return info


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('inputs', nargs='*', metavar='KIND=PATH')
    parser.add_argument('--download', nargs='+', choices=LAYERS)
    parser.add_argument('--field', action='append', default=[], metavar='KIND=FIELD')
    parser.add_argument('--member', action='append', default=[], metavar='KIND=SHPNAME')
    parser.add_argument('--crosswalk', type=Path)
    parser.add_argument('--out', type=Path, default=DEFAULT_DATA)
    args = parser.parse_args()
    parse = lambda ls: dict(s.split('=',1) for s in ls)
    inputs, fields, members = map(parse, [args.inputs, args.field, args.member])
    if not args.download and not inputs:
        parser.error('Supply a file or --download')
    atlas = args.out/'atlas.json'
    index = json.loads(atlas.read_text(encoding='utf8')) if atlas.is_file() else {'schema':1, 'layers':[]}
    layers = {x['kind']:x for x in index['layers']}
    crosswalk = mapping(args.out, args.crosswalk)
    for kind in list(inputs) + (args.download or []):
        if kind not in LAYERS:
            parser.error(f'Unsupported layer {kind}')
        path = Path(inputs[kind]) if kind in inputs else None
        raw = read_features(path, members.get(kind)) if path else download(kind)
        info = build(kind, raw, fields.get(kind), crosswalk, args.out, sha256(path.read_bytes()).hexdigest() if path else None)
        layers[kind] = info
        write(atlas, {'schema':1, 'layers':[layers[k] for k in sorted(layers)]})
