"""Refresh the Ontario GeoHub layers from a complete, dated GeoJSON extract.

Requires Shapely 2.1. Keep the raw, high-resolution batches outside the web root.
The province identifies unincorporated districts separately from upper tiers.
Power to administer a park cannot be inferred from a watershed or a park name.
"""
import argparse
from datetime import date
from hashlib import sha256
import json
import re
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from shapely import STRtree, MultiPolygon, from_geojson, get_parts, make_valid, to_geojson, set_precision
import boundaries
from import_fishing import DEFAULT_DATA, write
from reference_maps import match

FIELDS = {'park': 'PROTECTED_AREA_NAME_ENG', 'reserve': 'PROTECTED_AREA_NAME_ENG'}
SIZES = {'fmz': 20, 'wmu': 151, 'park': 344, 'reserve': 306, 'municipality': 414, 'upper': 30, 'authority': 36, 'preserve': 14}
FEDERAL = {
    'Fort St. Joseph Natural Historic Park': 'Fort St. Joseph National Historic Site',
    'Scotch Bonnet National WIldlife Area': 'Scotch Bonnet Island National Wildlife Area',
    'Rideau Canal': 'Rideau Canal National Historic Site',
}
# Use the ministry's formal name when the public name differs. Keep the code
# from every individual source feature, even for separate pieces of one site.
TOLERANCE = {'fmz': .00035, 'wmu': .00035, 'municipality': .00045, 'upper': .00055,
             'authority': .0005, 'federal': .0002, 'park': .00024, 'reserve': .00024,
             'preserve': .0002, 'municipal-park': .00006}
MARGINS = {'fmz': 90, 'wmu': 65, 'municipality': 100, 'upper': 120, 'park': 100,
           'authority': 120, 'reserve': 100, 'municipal-park': 120, 'federal': 140, 'preserve': 140}


def identifiers(kind):
    return sorted(boundaries.query(kind, {'where':'1=1','returnIdsOnly':'true','f':'json'})['objectIds'])


def collect(kind, folder):
    folder.mkdir(exist_ok=False,parents=True)
    ids = identifiers(kind)
    if not ids or len(set(ids)) != len(ids):
        raise ValueError('Unexpected object ID inventory')
    size = 4 if kind in ('fmz','upper','authority','park','wmu') else 10
    for start in range(0,len(ids),size):
        batch = ids[start:start+size]
        params = dict(objectIds=','.join(map(str,batch)),outFields='*',outSR=4326,
                      returnGeometry='true',geometryPrecision=6,f='geojson')
        url = boundaries.SOURCES[kind]+'/query?'+urlencode(params)
        request = Request(url, headers={'User-Agent':'AustinGarrod.ca Ontario Outdoors boundary importer'})
        with urlopen(request, timeout=120) as response:
            data = response.read()
        js = json.loads(data)
        if js.get('exceededTransferLimit') or sorted(f['properties']['OBJECTID'] for f in js['features']) != batch:
            raise ValueError('Source changed while reading '+kind)
        (folder/f'{start:04}.json').write_bytes(data)
    if ids != identifiers(kind):
        raise ValueError('Source changed during download')
    write(folder/'ids.json',ids)


def polygons(item):
    if item.is_empty:
        return
    if item.geom_type == 'Polygon':
        yield item
    elif item.geom_type in ('MultiPolygon','GeometryCollection'):
        for part in get_parts(item):
            yield from polygons(part)


def geometry(kind, original):
    if original.geom_type not in ('Polygon','MultiPolygon'):
        raise ValueError('Expected polygonal GeoHub geometry')
    value = original.simplify(TOLERANCE[kind], preserve_topology=True)
    if not value.is_valid:
        value = make_valid(value)
    value = set_precision(value, .00001)
    result = MultiPolygon(list(polygons(value)))
    if result.is_empty or not result.is_valid:
        raise ValueError('Invalid simplified '+kind+' geometry')
    return result


def name_for(kind,p):
    if kind in ('fmz','wmu'):
        return boundaries.identify(kind,p)[0]
    label = p.get(FIELDS.get(kind,'OFFICIAL_NAME')) or p.get('MUNICIPAL_NAME') or p.get('LEGAL_NAME')
    if kind == 'municipal-park' and not label:
        return 'Unnamed municipal park'
    if not label or not label.strip():
        raise ValueError('Missing name for '+kind)
    return label.strip()


def identify(kind, p, name, entries):
    if kind == 'federal':
        name = FEDERAL.get(name,name.removesuffix(' of Canada'))
    if kind == 'authority':
        name = {'Saugeen Valley Conservation Authority': 'Saugeen Conservation Authority',
                'Hamilton Region Conservation Authority': 'Hamilton Conservation Authority',
                'Nickel District Conservation Authority': 'Sudbury Conservation Authority'}.get(name,name)
    return match('ca-site' if kind == 'authority' else kind,
                 {'name':name,'authority':name, 'tier':p.get('MUNICIPAL_TYPE','').lower().split(' ')[0],
                  'shortName':re.sub('^.*? OF ','',name)},entries)


def batch(folder, digest):
    seen = []
    for file in sorted(folder.glob('[0-9]*.json')):
        content = file.read_bytes()
        digest.update(content)
        js = json.loads(content)
        if js.get('exceededTransferLimit') or js['type'] != 'FeatureCollection':
            raise ValueError('Incomplete GeoHub batch '+file.name)
        for feature in js['features']:
            p = feature['properties']
            seen.append(p['OBJECTID'])
            yield p,from_geojson(json.dumps(feature['geometry'],separators=(',',':')))
    if sorted(seen) != json.loads((folder/'ids.json').read_bytes()) or len(seen) != len(set(seen)):
        raise ValueError('GeoHub inventory mismatch for '+folder.name)


def build(kind,folder,out,entries,when):
    digest = sha256()
    references, owners = {}, set()
    if kind == 'municipal-park':
        municipal = json.loads((out/'boundaries/municipality.geojson').read_bytes())['features']
        shapes = [from_geojson(json.dumps(a['geometry'])) for a in municipal]
        tree = STRtree(shapes)
    def raw():
        for props, original in batch(folder,digest):
            if kind=='upper' and props['MUNICIPAL_TYPE']=='District':
                continue
            name = name_for(kind,props)
            key = str(props['OGF_ID'])
            if kind == 'municipal-park':
                # Return the municipality to contact. This is not an assertion
                # that a parcel is public or belongs to that municipality.
                point = original.representative_point()
                candidates = {municipal[i]['properties']['authority'] for i in tree.query(point,predicate='intersects')}
                if len(candidates)==1:
                    references[kind+':'+key] = candidates.pop()
                name = re.sub('^Potential ', 'Proposed ', name)
            elif kind not in ('fmz','wmu'):
                area = identify(kind,props,name,entries)
                references[kind+':'+key] = area['id']
                owners.add(area['id'])
                name = area['name']
            else:
                owners.add(name)
            props['DISPLAY_NAME'] = name
            yield {'properties':props, 'geometry':json.loads(to_geojson(geometry(kind,original)))}
    result = boundaries.build(kind,raw(),'DISPLAY_NAME',references,out,
        provenance={'retrieved':when,'marginMetres':MARGINS[kind],
                    'generalized':True})
    result['inputSha256'] = digest.hexdigest()
    if kind in SIZES and len(owners) != SIZES[kind]:
        raise ValueError('Unmatched authority inventory for '+kind)
    return result


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('folder',type=Path)
    cli.add_argument('--date',type=date.fromisoformat,required=True)
    cli.add_argument('--download',action='store_true')
    cli.add_argument('--out',type=Path,default=DEFAULT_DATA)
    cli.add_argument('--layers',nargs='+',choices=boundaries.LAYERS,default=list(boundaries.LAYERS))
    args=cli.parse_args()
    atlas=args.out/'atlas.json'
    entries=json.loads((args.out/'authorities.json').read_bytes())
    layers={layer['kind']:layer for layer in json.loads(atlas.read_bytes())['layers']}
    for kind in args.layers:
        directory=args.folder/kind
        if args.download:
            collect(kind,directory)
        layers[kind]=build(kind,directory,args.out,entries,args.date.isoformat())
        write(atlas,{'schema':1,'layers':[layers[k] for k in sorted(layers)]})

if __name__=='__main__':
    main()
