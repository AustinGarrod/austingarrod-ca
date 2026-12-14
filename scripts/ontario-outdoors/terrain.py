"""Generate optional labelled MVT contours from a local Mapterhorn Terrarium extract.

Mapterhorn credits and source terms: https://mapterhorn.com/attribution/
Terrarium encodes metres as R * 256 + G + B / 256 - 32768.
"""
from functools import lru_cache
from gzip import compress
from io import BytesIO
from math import floor, ceil
from field_archive import WEBP, encode, expand, tiles, write
from maps import covers, require

STEP = {9: 100, 10: 50, 11: 20, 12: 10}
PIXELS = 512
EXTENT = 4096


def decode(payload):
    from PIL import Image
    import numpy as np
    with Image.open(BytesIO(payload)) as im:
        require(im.size == (PIXELS, PIXELS) and im.format == 'WEBP' and im.mode == 'RGB',
                'Expected a 512px RGB Terrarium WebP tile')
        rgb = np.asarray(im, dtype=np.float32)
        heights = rgb[:, :, 0]*256 + rgb[:, :, 1] + rgb[:, :, 2]/256 - 32768
    require(heights.min() >= -12000 and heights.max() <= 9000, 'Invalid Terrarium elevation')
    return heights


def vertices(get, z, x, y):
    """Sample terrain on the shared tile edges using the same neighbours on both sides."""
    import numpy as np
    a = get(z,x,y)
    require(a is not None, 'Missing terrain tile at '+str((z,x,y)))
    n = a.shape[0]
    padded = np.pad(a, 1, mode='edge')
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            if not dx and not dy:
                continue
            other = get(z, x+dx, y+dy)
            if other is None:
                continue  # Only the outside edge of the supplied extract has no collar.
            def axis(d):
                return (slice(1,n+1),slice(None)) if not d else ((0,-1) if d<0 else (-1,0))
            ex, ix = axis(dx)
            ey, iy = axis(dy)
            padded[ey,ex] = other[iy,ix]
    return (padded[:-1,:-1]+padded[:-1,1:]+padded[1:,:-1]+padded[1:,1:])/4


def field(tag, data):
    return encode(tag*8+2)+encode(len(data))+data


def coordinate(delta):
    return encode(delta*2 if delta >= 0 else -delta*2-1)


def mvt(heights, interval):
    import contourpy
    import numpy as np
    axis = np.linspace(0, EXTENT, len(heights))
    mesh = contourpy.contour_generator(x=axis, y=axis, z=heights, name='serial', line_type='Separate')
    lines = bytearray()
    values = bytearray()
    index = 0
    for level in range((floor(heights.min()/interval)+1)*interval, ceil(heights.max()), interval):
        geometry = bytearray()
        x, y = 0, 0
        for line in mesh.lines(level):
            coords = np.rint(line).astype(np.int32)
            keep = np.concatenate(([True],np.any(np.diff(coords,axis=0),axis=1)))
            path = coords[keep].tolist()
            if len(path)<2:
                continue
            for i, (px, py) in enumerate(path):
                if i == 0:
                    geometry.extend(encode(9))  # MoveTo
                if i == 1:
                    geometry.extend(encode(8*(len(path)-1)+2))  # LineTo
                geometry.extend(coordinate(px-x))
                geometry.extend(coordinate(py-y))
                x,y = px,py
        if geometry:
            values.extend(field(4,b'\x30'+coordinate(level)))  # sint64 value in metres
            tags = field(2,b'\x00'+encode(index))
            lines.extend(field(2,tags+b'\x18\x02'+field(4,geometry)))
            index += 1
    # Keep an empty layer for flat terrain so coverage can be distinguished from missing data.
    return field(3,b'\x78\x02'+field(1,b'contour')+lines+field(3,b'ele')+values+b'\x28'+encode(EXTENT))


def contours(source, bounds, x, y, path):
    require(source.kind == WEBP and source.low <= 9 and source.high >= 12 and covers(source.bounds,bounds),
            'A Mapterhorn z9–12 WebP extract covering the whole region is required')

    @lru_cache(maxsize=36)
    def height(z, col, row):
        payload = source.tile(z,col,row)
        return decode(expand(payload,source.compression)) if payload else None

    def stream():
        for pos in tiles(x,y,9,12):
            grid = vertices(height,*pos)
            yield pos, compress(mvt(grid, STEP[pos[0]]), mtime=0)

    try:
        write(path,bounds,{'vector_layers':[{'id':'contour','fields':{'ele':'Number'},
              'minzoom':9,'maxzoom':12,'description':'Derived contours in metres'}]},stream())
    finally:
        height.cache_clear()
