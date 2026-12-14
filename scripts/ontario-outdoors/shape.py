"""Read the polygon SHP/DBF pair in a Land Information Ontario distribution.

Read members in place. Never extract paths or evaluate supplied code. Coordinate
transforms are optional for projected third-party exports only.
"""
from datetime import date
from pathlib import PurePosixPath
from struct import unpack_from
from zipfile import ZipFile
import re


def projection(wkt):
    if not wkt.strip():
        raise ValueError("Missing .prj. Supply WGS84 GeoJSON or the complete SHP ZIP.")
    if re.search(r'^\s*GEOGCS\[', wkt, re.I) and re.search(r'(NAD[_ ]?83|North_American_1983|WGS[_ ]?1984|WGS[_ ]?84)', wkt, re.I):
        return lambda x, y: (x, y)
    try:
        from pyproj import CRS, Transformer
    except ImportError as exc:
        raise ValueError("This archive uses a projected CRS. Use pyproj or export EPSG:4326 GeoJSON.") from exc
    return Transformer.from_crs(CRS.from_wkt(wkt), 4326, always_xy=True).transform


def dbf(data, encoding):
    length, offset, stride = unpack_from('<IHH', data, 4)
    if length * stride + offset > len(data) or offset < 33:
        raise ValueError('Truncated DBF')
    fields = []
    for p in range(32, offset-1, 32):
        name = data[p:p+11].split(b'\0')[0].decode('ascii').upper()
        fields.append((name, chr(data[p+11]), data[p+16]))
    if sum(w for _, _, w in fields) + 1 != stride:
        raise ValueError('Inconsistent DBF record width')
    for n in range(length):
        pos = offset + n * stride
        if data[pos] == 42:
            yield None
            continue
        row = {}
        pos += 1
        for name, kind, width in fields:
            text = data[pos:pos+width].strip(b'\x00 ').decode(encoding)
            pos += width
            if text and kind == 'D' and text != '00000000':
                text = date(int(text[:4]), int(text[4:6]), int(text[6:8])).isoformat()
            row[name] = text
        yield row


def contains(ring, p):
    x, y = p
    inside = False
    for (ax, ay), (bx, by) in zip(ring, ring[1:]):
        if (ay > y) != (by > y) and x < (bx-ax)*(y-ay)/(by-ay)+ax:
            inside = not inside
    return inside


def polygons(rings):
    # ESRI shells are clockwise. GeoJSON uses the opposite winding.
    shells, holes = [], []
    for ring in rings:
        if not ring or len(ring) < 4 or ring[0] != ring[-1]:
            raise ValueError('Unclosed or degenerate shapefile ring')
        signed = sum(x*y2-x2*y for (x, y), (x2, y2) in zip(ring, ring[1:]))
        if signed < 0:
            shells.append((-signed, [ring[::-1]]))
        elif signed > 0:
            holes.append(ring[::-1])
        else:
            raise ValueError('Zero-area shapefile ring')
    shells.sort(key=lambda x: x[0])
    for hole in holes:
        for _, poly in shells:
            if contains(poly[0], hole[0]):
                poly.append(hole)
                break
        else:
            raise ValueError('Interior ring outside every exterior in the supplied SHP')
    return [poly for _, poly in shells]


def read_polygons(path, member=None):
    with ZipFile(path) as z:
        if sum(info.file_size for info in z.infolist()) > 2_147_483_648:
            raise ValueError('Archive exceeds 2 GiB uncompressed')
        names = {n.lower(): n for n in z.namelist()}
        candidates = [n for n in names if n.endswith('.shp') and not PurePosixPath(n).name.startswith('.')]
        if member:
            candidates = [n for n in candidates if member.lower() == PurePosixPath(n).stem]
        if len(candidates) != 1:
            raise ValueError(f'Choose one polygon member using --member from {candidates}')
        base = candidates[0][:-4]
        transform = projection(z.read(names[base+'.prj']).decode('utf-8-sig'))
        cp = z.read(names[base+'.cpg']).decode('ascii').strip() if base+'.cpg' in names else '1252'
        encoding = {'UTF-8':'utf-8', 'UTF8':'utf-8', '65001':'utf-8', '1252':'cp1252',
                    'CP1252':'cp1252', 'ISO-8859-1':'latin1', 'ANSI 1252':'cp1252'}.get(cp.upper())
        if not encoding:
            raise ValueError(f'Unsupported .cpg {cp}')
        records = dbf(z.read(names[base+'.dbf']), encoding)
        with z.open(names[base+'.shp']) as shp:
            header = shp.read(100)
            if len(header) != 100 or unpack_from('>I', header)[0] != 9994 or unpack_from('<I', header, 32)[0] not in (5,15,25):
                raise ValueError('Expected SHP polygon, polygon Z or polygon M')
            for fields in records:
                _, words = unpack_from('>II', shp.read(8))
                if words > 268_435_456:
                    raise ValueError('Oversized polygon')
                record = shp.read(words * 2)
                if len(record) != words * 2:
                    raise ValueError('Truncated SHP')
                if fields is None or unpack_from('<I', record)[0] == 0:
                    continue
                parts, points = unpack_from('<II', record, 36)
                if parts < 1 or points < 4 or 44 + 4*parts + 16*points > len(record):
                    raise ValueError('Malformed SHP counts')
                starts = list(unpack_from(f'<{parts}I', record, 44)) + [points]
                if starts[0] != 0 or starts != sorted(starts):
                    raise ValueError('Malformed part offsets')
                rings = [[transform(*unpack_from('<dd', record, 44 + 4*parts + 16*i))
                          for i in range(start, end)] for start, end in zip(starts, starts[1:])]
                yield {'type': 'Feature', 'properties': fields,
                       'geometry': {'type': 'MultiPolygon', 'coordinates': polygons(rings)}}
            if shp.read(1):
                raise ValueError('More polygon records than DBF entries')
