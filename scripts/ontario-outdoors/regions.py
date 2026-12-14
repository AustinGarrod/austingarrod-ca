"""Create reproducible, tile-aligned Ontario download areas from the actual FMZ and WMU polygons.

The default output is a public coverage plan. Add --base and --date for a local
Protomaps or OpenMapTiles staging configuration. Files are not downloaded here.
"""
import argparse
from collections import defaultdict
from datetime import date
from math import asinh, atan, degrees, floor, pi, radians, sinh, tan
from pathlib import Path
import json
import maps

DATA = maps.TARGET.parent/'data'
ZOOM = 9
N = 2 ** ZOOM


def project(lon, lat):
    return ((lon+180)/360*N, (1-asinh(tan(radians(lat)))/pi)/2*N)


def invert(x, y):
    return (x/N*360-180, degrees(atan(sinh(pi*(1-2*y/N)))))


def occupied(path):
    """All tiles containing an exterior edge or an interior cell centre.

    A hole still has surrounding terrain worth saving. Include it rather than
    risk dropping a small island or a narrow shoreline at a cell boundary.
    """
    result = set()
    rows = defaultdict(list)
    x, y = project(*path[0])
    for point in path[1:]:
        u,v = project(*point)
        events = [0.0,1.0]
        if u != x:
            events.extend((a-x)/(u-x) for a in range(floor(min(u,x))+1, floor(max(u,x))+1))
        if v != y:
            events.extend((b-y)/(v-y) for b in range(floor(min(v,y))+1, floor(max(v,y))+1))
            for j in range(floor(min(v,y)),floor(max(v,y))+1):
                if (y>j+.5)!=(v>j+.5):
                    rows[j].append(x+(u-x)*(j+.5-y)/(v-y))
        events.sort()
        for a,b in zip(events,events[1:]):
            mid=(a+b)/2
            result.add((floor(x+(u-x)*mid),floor(y+(v-y)*mid)))
        result.add((floor(x),floor(y)))
        x,y=u,v
    for j, xs in rows.items():
        xs.sort()
        maps.require(len(xs)%2==0, 'An open management area ring cannot define download coverage')
        for left,right in zip(xs[::2],xs[1::2]):
            result.update((i,j) for i in range(floor(left),floor(right)+1))
    return result


def grid(folder=DATA):
    cells=defaultdict(set)
    for kind in ('fmz','wmu'):
        layer=json.loads((folder/'boundaries'/(kind+'.geojson')).read_text(encoding='utf8'))
        for f in layer['features']:
            code=f['properties']['code']
            for polygon in f['geometry']['coordinates']:
                for tile in occupied(polygon[0]):
                    cells[tile].add(kind.upper()+' '+code)
    # A named river can continue beyond the simplified provincial outline.
    # Include reference locations in downloads without changing zone membership.
    waters=json.loads((folder/'waters.json').read_text(encoding='utf8'))
    guide=json.loads((folder/'fishing.json').read_text(encoding='utf8'))
    zones=defaultdict(set)
    for row in guide['rules']:
        if row.get('link'):
            zones[row['link']].add('FMZ '+row['zone'])
    def include(point, links):
        if point:
            tile=tuple(map(floor, project(*point)))
            if tile not in cells:
                cells[tile].update(*(zones[link] for link in links))
    for water in waters['waters']:
        include(water['point'], water['links'])
    for link, points in waters['sanctuaries'].items():
        for point in points:
            include(point, [link])
    for site in json.loads((folder/'access.json').read_text(encoding='utf8'))['sites']:
        include(site['point'], [])
    return cells


def choose_names(folder):
    markers=defaultdict(list)
    authorities=json.loads((folder/'authorities.json').read_text(encoding='utf8'))
    waters=json.loads((folder/'waters.json').read_text(encoding='utf8'))['waters']
    for a in authorities + waters:
        if not a.get('point') or not a['name'] or 'Unnamed' in a['name']:
            continue
        name=a['name'].split(', ')[0]
        x,y=project(*a['point'])
        i,j=floor(x),floor(y)
        priority={'municipality':0,'park':1,'federal':1,'reserve':2}.get(a.get('kind'),3)
        markers[(i,j)].append((priority,(x-i-.5)**2+(y-j-.5)**2,name))
    return {t:min(candidates)[2] for t,candidates in markers.items()}


def plan(folder=DATA):
    names=choose_names(folder)
    areas=[]
    for (i,j),zones in sorted(grid(folder).items(),key=lambda item:(item[0][1],item[0][0])):
        w,n=invert(i,j)
        e,s=invert(i+1,j+1)
        lon,lat=invert(i+.5,j+.5)
        title=names.get((i,j), f'{lat:.2f}° N, {-lon:.2f}° W')
        box=[round(t,7) for t in (w,s,e,n)]
        maps.require(maps.valid_box(box),'Unexpected Ontario extent')
        areas.append({'id':f'on-{ZOOM}-{i}-{j}','name':f'{title} · {i}-{j}','bounds':box,'zones':sorted(zones)})
    return sorted(areas,key=lambda r:r['name'].casefold())


def source_mask(areas, collar=0):
    """Emit contiguous row spans for a single pmtiles extract --region request.

    FeatureCollection keeps shared tile edges unambiguous. Include the full
    outer rows of each planned area. Terrain neighbours share edge samples.
    """
    cells = defaultdict(set)
    for area in areas:
        slug,level,x,y = area['id'].split('-')
        maps.require(slug=='on' and int(level)==ZOOM, 'Expected a z9 Ontario cell')
        for row in range(int(y)-collar,int(y)+collar+1):
            cells[row].update(range(int(x)-collar,int(x)+collar+1))
    features = []
    for j,columns in sorted(cells.items()):
        cols = sorted(columns)
        left = last = cols[0]
        for current in cols[1:] + [cols[-1]+2]:
            if current!=last+1:
                west,north = invert(left,j)
                east,south = invert(last+1,j+1)
                edge = [[west,north],[west,south],[east,south],[east,north],[west,north]]
                features.append(dict(type='Feature',properties={},
                    geometry=dict(type='Polygon',coordinates=[edge])))
                left = current
            last = current
    return dict(type='FeatureCollection',features=features)


def layer(file, when, schema, attribution, license):
    maps.require(when and date.fromisoformat(when)<=date.today(), 'Provide the source edition date')
    return {'schema':schema,'file':str(file.resolve()),'date':when,'attribution':attribution,'license':license,
            'extract':True,'maxZoom':14}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out',type=Path,default=maps.ROOT/'output/ontario-outdoors/regions.json')
    parser.add_argument('--base',type=Path,help='Local Ontario PMTiles v3 basemap archive')
    parser.add_argument('--date',help='Basemap edition YYYY-MM-DD')
    parser.add_argument('--schema',choices=['protomaps','openmaptiles'],default='protomaps')
    parser.add_argument('--credit',help='Credit all sources used in your basemap')
    parser.add_argument('--license',default='https://www.openstreetmap.org/copyright')
    terrain=parser.add_mutually_exclusive_group()
    terrain.add_argument('--contours',type=Path,help='Terrain archive with a contour layer in metres')
    terrain.add_argument('--elevation',type=Path,help='Local Mapterhorn Terrarium WebP archive at z9–12')
    parser.add_argument('--native',action='store_true',help='Cut tile-aligned packs in Python instead of go-pmtiles')
    parser.add_argument('--terrain-date')
    parser.add_argument('--terrain-credit')
    parser.add_argument('--terrain-license')
    parser.add_argument('--region',action='append',help='Limit a trial extraction to a specified area ID')
    args=parser.parse_args()
    out=args.out.resolve()
    maps.require(not any(p in out.parents for p in (maps.ROOT/'public',maps.ROOT/'dist')),
                 'Keep source file paths private')
    areas=plan()
    if args.region:
        areas=[a for a in areas if a['id'] in args.region]
        maps.require(len(areas)==len(set(args.region)),'Unknown region requested')
    spec={'schema':1,'regions':areas}
    if args.base:
        source='Protomaps' if args.schema=='protomaps' else 'OpenMapTiles'
        spec['base']=layer(args.base,args.date,args.schema,
                           args.credit or (source+' · © OpenStreetMap contributors'),args.license)
        if args.native:
            spec['base']['extract']='tiles'
    if args.elevation:
        maps.require(args.base,'Add a basemap before contours')
        spec['contours']=layer(args.elevation,args.terrain_date,'contours',
             args.terrain_credit or 'Terrain derived from Mapterhorn and its contributors',
             args.terrain_license or 'https://mapterhorn.com/attribution/')
        spec['contours'].update(extract='terrarium',maxZoom=12)
    if args.contours:
        maps.require(args.base and args.terrain_credit and args.terrain_license,'Specify the terrain attribution and licence')
        spec['contours']=layer(args.contours,args.terrain_date,'contours',args.terrain_credit,args.terrain_license)
        if args.native:
            spec['contours']['extract']='tiles'
            spec['contours']['maxZoom']=12
    out.parent.mkdir(parents=True,exist_ok=True)
    for name,collar in [('base',0),('terrain',1)]:
        mask = out.with_name(out.stem+'-'+name+'.geojson')
        mask.write_text(json.dumps(source_mask(areas,collar),separators=(',',':'))+'\n',encoding='utf8',newline='\n')
    out.write_text(json.dumps(spec,ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
    print(f'{len(areas)} download areas at zoom {ZOOM}. '+
          ('Ready for local extraction.' if args.base else 'Coverage plan only. No archives staged.'))


if __name__=='__main__':
    main()
