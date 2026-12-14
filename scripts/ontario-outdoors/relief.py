"""Coarse Ontario land contours for the optional regional overview.

Source grid is SRTM30 land, 30 arc seconds. Read only the six pinned PNGs
listed below. A positive land mask and buffered lake exclusions prevent
drawing coastlines, seafloor or lake depths as terrain. No bathymetry, raw
raster, third-party software or cartographic style is redistributed.
Use terrain.py with a regional elevation archive for detailed contours.
"""
from collections import defaultdict
from gzip import compress, decompress
from hashlib import sha256
from itertools import pairwise
from pathlib import Path
import json
import sys

from field_archive import encode, tile_id, write
from maps import ROOT, require
from regions import project
from roads import chains, clip, SIDE
from terrain import coordinate, field
from trails import labelled_tile

REFERENCE = ROOT/'public/utilities/ontario-outdoors'
VIA = 'https://github.com/jaanga/terrain-srtm30-plus-data-10degree/tree/46eaad165957807c27702b0fe3bd27fbe1a8f89a/images'
NOTES = 'https://github.com/jaanga/terrain-srtm30-plus/blob/654a0d5fb615bbff0f905831bb6cc5c4e1a490e1/srtm-license-copyright/README.V9.0.txt'
CREDIT = 'Land elevation · NASA / USGS SRTM30 via Scripps and Jaanga. Land and lake masks · Natural Earth.'
PINS = {
    "n50w090.png": "c399a0df8174c5a5bd53b4ce2f19ad7dc050770b363a640ebce8cc93b8b4bd58",
    "n40w100.png": "702817455aee79835b964fa5cc7d4cea314ccd6e05ae074cb1453e1f9ef68405",
    "n40w090.png": "e5df921844bccafe7fa32cf127eb6075351c4922e62cdf0eb57524deade259ec",
    "n40w080.png": "bb5a536ae943b075334194b67d49c3cb2a2614e7c6d8487b07b55f12c0e92db8",
    "n50w100.png": "22bd5817758ff5b72788905a9dedbc3648d2dc7ef02a24ee7f165a55f06ea299",
    "n50w080.png": "7e2524c3e23d0d0015c0b8aa8fc9b51a34c5374c66c379c431832526d77f5206"
}
BOUNDS = [-95.5, 41.5, -74, 57.1]
ZOOM, STEP = 7, 100
LEVELS = range(100, 701, STEP)
ROWS, COLS, PER_DEGREE = 2400, 3600, 120


def decode(source):
    from PIL import Image
    import numpy as np
    with Image.open(source) as image:
        require(image.mode=='RGBA' and image.size==(1200,1200) and image.format=='PNG',
                'Expected a 10-degree SRTM30 heightmap')
        raw = np.asarray(image)
        require((raw[:,:,3]==255).all(), 'Invalid terrain image')
        return (raw[:,:,0].astype('int32')+256*raw[:,:,1]).astype('int16')


def mask(overview):
    from PIL import Image, ImageDraw, ImageFilter
    import numpy as np

    def paint(image, geom, value):
        draw=ImageDraw.Draw(image)
        groups=geom['coordinates'] if geom['type']=='MultiPolygon' else [geom['coordinates']]
        for rings in groups:
            for i, ring in enumerate(rings):
                pixels=[((x+100)*PER_DEGREE,(60-y)*PER_DEGREE) for x,y,*_ in ring]
                draw.polygon(pixels,fill=value if i==0 else 0)

    province=Image.new('L',(COLS,ROWS))
    lakes=Image.new('L',(COLS,ROWS))
    for f in overview['features']:
        kind=f['properties']['kind']
        if kind=='ontario':
            paint(province,f['geometry'],255)
        elif kind=='lake':
            paint(lakes,f['geometry'],255)
    # Discard a margin along large water bodies and the edge of the province.
    return np.asarray(province.filter(ImageFilter.MinFilter(3))) > np.asarray(lakes.filter(ImageFilter.MaxFilter(7)))


def grid(directory):
    import numpy as np
    def read(lat, lon):
        path=directory/f'n{lat}w{lon:03d}.png'
        require(sha256(path.read_bytes()).hexdigest()==PINS[path.name], 'Unknown SRTM30 data file '+path.name)
        return decode(path)
    heights=np.vstack([np.hstack([read(y,x) for x in (100,90,80)]) for y in (50,40)])
    land=mask(json.loads((REFERENCE/'data/overview.json').read_bytes()))
    return np.ma.masked_where(~land | (heights<20) | (heights>800),heights)


def collect(heights):
    import numpy as np
    import contourpy
    groups=defaultdict(lambda:defaultdict(set))
    scale=2**(ZOOM-9)*SIDE
    # SRTM30 pixel centres. Preserve the common samples across 10-degree seams.
    x=-100+(np.arange(COLS)+.5)/PER_DEGREE
    y=60-(np.arange(ROWS)+.5)/PER_DEGREE
    mesh=contourpy.contour_generator(x=x,y=y,z=heights,name='serial',line_type='Separate',corner_mask=False)
    count=0
    for level in LEVELS:
        label=f'{level} m','index' if level%200==0 else 'level',level
        for path in mesh.lines(level):
            if len(path)<4:
                continue
            count+=1
            points=((round(u*scale),round(v*scale)) for u,v in (project(*pt) for pt in path))
            for a,b in pairwise(points):
                if a==b:
                    continue
                for i in range(min(a[0],b[0])//SIDE,max(a[0],b[0])//SIDE+1):
                    for j in range(min(a[1],b[1])//SIDE,max(a[1],b[1])//SIDE+1):
                        part=clip(a,b,i*SIDE,j*SIDE,SIDE)
                        if part and part[0]!=part[1]:
                            groups[ZOOM,i,j][label].add(tuple(sorted(part)))
    return groups,count


def label_points(items):
    """Choose actual vertices on long lines, spaced apart even on tight curves."""
    paths=[(label[0],path) for label,edges in sorted(items.items()) for path in chains(edges) if len(path)>4]
    placed=defaultdict(list)
    layer=bytearray(b'\x78\x02'+field(1,b'relief-label'))
    names={}
    gap=720
    for name,path in sorted(paths,key=lambda row:-len(row[1])):
        for x,y in path[2:-2:3]:
            i,j=x//gap,y//gap
            if min(x,y,SIDE-x,SIDE-y)<140:
                continue
            if any((x-u)**2+(y-v)**2<gap*gap for a in range(i-1,i+2) for b in range(j-1,j+2)
                   for u,v in placed.get((a,b),())):
                continue
            placed[i,j].append((x,y))
            tags=encode(0)+encode(names.setdefault(name,len(names)))
            point=encode(9)+coordinate(x)+coordinate(y)
            layer.extend(field(2,field(2,tags)+b'\x18\x01'+field(4,point)))
    layer.extend(field(3,b'name'))
    for name in names:
        layer.extend(field(4,field(1,name.encode())))
    return field(3,layer+b'\x28'+encode(SIDE))


def tile(items):
    lines=decompress(labelled_tile(items,b'relief'))
    return compress(lines+label_points(items),mtime=0)


def build(directory):
    heights=grid(directory)
    for x,y,low,high in [(-79.63,43.67,150,190),(-78.6,45.56,415,535),(-81.3,48.5,270,355),
                          (-80.754,47.318,550,700),(-78.3,43.72,None,None),(-87,47.75,None,None)]:
        row,col=int((60-y)*PER_DEGREE),int((x+100)*PER_DEGREE)
        valid=heights.mask[row,col] if low is None else low<=heights[row,col]<=high
        require(valid, 'Check the land mask and terrain registration')
    groups,count=collect(heights)
    info=dict(credit=CREDIT,url=NOTES,via=VIA,bounds=BOUNDS,step=STEP,features=count,zoom=ZOOM,cells=len(groups))
    metadata={**info,'name':'Ontario · regional terrain, 100 m interval',
              'vector_layers':[{'id':'relief','fields':{'name':'String','kind':'String'},
                                'minzoom':ZOOM,'maxzoom':ZOOM},
                               {'id':'relief-label','fields':{'name':'String'},'minzoom':ZOOM,'maxzoom':ZOOM}]}
    target=REFERENCE/'reference/relief.pmtiles'
    keys=sorted(groups,key=lambda key:tile_id(*key))
    write(target,BOUNDS,metadata,((key,tile(groups[key])) for key in keys))
    info.update(bytes=target.stat().st_size,sha256=sha256(target.read_bytes()).hexdigest())
    (ROOT/'src/utilities/ontario-outdoors/relief.json').write_bytes((json.dumps(info,ensure_ascii=False,indent=2)+'\n').encode())
    print(f'{count} land contours, {len(groups)} cells, {info["bytes"]:,} bytes')


if __name__=='__main__':
    if len(sys.argv)!=2:
        raise SystemExit('Pass the directory containing the six original PNGs from '+VIA)
    build(Path(sys.argv[1]))
