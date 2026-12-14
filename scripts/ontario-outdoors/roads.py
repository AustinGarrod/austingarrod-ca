"""Build the optional Ontario road reference from public ORN coordinates.

Use the pinned public offline data at VIA, under Ontario/tile. No live map
service or tile scraping. Extract only underlying line coordinates. Discard
coverage classes, attribute tables, labels and styling. Drop padding and
duplicate segments, then retile on an independent, uniform z9 grid.

Input formats
https://github.com/Esri/raster-tiles-compactcache/blob/master/CompactCacheV2.md
https://github.com/mapbox/vector-tile-spec/tree/master/2.1
"""
from collections import defaultdict
from hashlib import sha1, sha256
from io import BytesIO
from itertools import pairwise
from pathlib import Path
import argparse
import json
import re
import struct

from field_archive import GZIP, encode, expand, number, tile_id, write
from maps import ROOT, require
from terrain import field, coordinate

REF = 'f8cce898126cac545b54b55b0e49e0bf9475c271'
VIA = 'https://github.com/asage101/Ontario-Road-Connectivity/tree/'+REF
SOURCE = 'https://open.canada.ca/data/en/dataset/f61ce160-e432-4f4d-a06c-508b3da384f9'
CREDIT = 'Contains information licensed under the Open Government Licence – Ontario.'
BOUNDS = [-95.35, 41.55, -74.2, 57]
ZOOM, SIDE = 9, 8192
TILES = {
    'L05/R0000C0000.bundle': ('a5108315f840e7a45088cfbdc661767f033bb8f4', 426575),
    'L06/R0000C0000.bundle': ('5435f74ece475bd1031011315b1112481562325d', 672803),
    'L07/R0000C0000.bundle': ('f96c372cb308237412c05063a8bdc24d455ff106', 1049237),
    'L08/R0000C0000.bundle': ('e15454193872f77e20a0aed963957d60c440b6c0', 1748161),
    'L09/R0080C0000.bundle': ('2e009f15dc03dc7ec2a7ccf0dc84b65317c6767b', 329877),
    'L09/R0080C0080.bundle': ('a868c1690936a8072dd4b3df2c1217ea0cb4b74e', 1943425),
    'L10/R0100C0100.bundle': ('ec9047fe8e13ed55d899d283509725d1744df409', 2685794),
    'L11/R0280C0200.bundle': ('2f94cb26506da75164543a8a2169ce62762edee7', 1481958),
    'L12/R0580C0400.bundle': ('73e877a6952dddf1cb6670c69d0d2cc32f217934', 1031500),
    'L12/R0580C0480.bundle': ('2b6fbf55ccff1f91c17dba76ba74fbf75288f3bf', 269418),
    'L13/R0b80C0880.bundle': ('553a3fa7018e1418154d964952d4e7a0ebb4602f', 254778),
}


def unpack(folder):
    """Compact cache v2, 128² cells with 40-bit offsets and 24-bit lengths."""
    for name, (checksum, size) in TILES.items():
        raw = (folder / name).read_bytes()
        require(len(raw) == size and sha1(b'blob %d\0' % size + raw).hexdigest() == checksum,
                'Use the pinned ORN source for '+name)
        zoom, row, col = re.fullmatch(r'L(\d+)/R([\da-f]+)C([\da-f]+)\.bundle', name).groups()
        end = 64 + (128*128*8)
        for i, (entry,) in enumerate(struct.iter_unpack('<Q', raw[64:end])):
            pos, length = entry & ((1 << 40) - 1), entry >> 40
            if length:
                require(end <= pos and pos + length <= size, 'Invalid cache record')
                key = int(zoom), int(col, 16) + i % 128, int(row, 16) + i // 128
                yield key, expand(raw[pos:pos+length], GZIP)


def fields(data):
    stream = BytesIO(data)
    while stream.tell() < len(data):
        tag = number(stream)
        if tag & 7 == 0:
            yield tag >> 3, number(stream)
        elif tag & 7 == 2:
            n = number(stream)
            require(n <= len(data) - stream.tell(), 'Truncated field')
            yield tag >> 3, stream.read(n)
        else:
            raise ValueError('Unsupported wire format')


def paths(data):
    stream = BytesIO(data)

    def delta():
        n = number(stream)
        return (n >> 1) ^ -(n & 1)

    x = y = 0
    while stream.tell() < len(data):
        require(number(stream) == 9, 'Expected a single starting point')
        x, y = x+delta(), y+delta()
        points = [(x, y)]
        line = number(stream)
        require(line & 7 == 2 and 0 < line >> 3 <= len(data)//2, 'Invalid line')
        for _ in range(line >> 3):
            x, y = x+delta(), y+delta()
            points.append((x, y))
        yield points


def geometry(data):
    for key, contents in fields(data):
        if key != 3:
            continue
        layer = list(fields(contents))
        attrs = dict(layer)
        require(attrs[1] == b'Ontario_Road_we_Simp_Project', 'Wrong source')
        width = attrs.get(5, 4096)
        require(4096 <= width <= 524288 and width & (width-1) == 0, 'Unexpected extent')
        for tag, feature in layer:
            if tag == 2:
                row = dict(fields(feature))
                require(row[3] == 2, 'Expected road lines')
                for points in paths(row[4]):
                    yield width, points


def clip(p, q, west, north, width):
    """Liang-Barsky clipping to a square, converting to local coordinates."""
    x, y = p[0] - west, p[1] - north
    u, v = q[0] - west, q[1] - north
    if 0 <= x <= width and 0 <= y <= width and 0 <= u <= width and 0 <= v <= width:
        return (x, y), (u, v)
    first, last = 0, 1
    dx, dy = u-x, v-y
    for a, b in ((-dx, x), (dx, width-x), (-dy, y), (dy, width-y)):
        if a > 0:
            last = min(last, b/a)
        elif a < 0:
            first = max(first, b/a)
        elif b < 0:
            return
        if last <= first:
            return
    return (round(x+first*dx), round(y+first*dy)), (round(x+last*dx), round(y+last*dy))


def collect(folder):
    tiles = dict(unpack(folder))
    parents = {(z-1, x//2, y//2) for z, x, y in tiles}
    groups = defaultdict(set)
    # Leaf resolution varies by population density. Do not mix in coarser
    # copies of the same roads. This reference cannot establish access.
    for (z, x, y), data in sorted(tiles.items()):
        if (z, x, y) in parents:
            continue
        for width, points in geometry(data):
            factor = SIDE * 2**(ZOOM-z) / width
            for p, q in pairwise(points):
                segment = clip(p, q, 0, 0, width)
                if not segment:
                    continue
                a, b = [(round((x*width+u)*factor), round((y*width+v)*factor)) for u, v in segment]
                if a == b:
                    continue
                for i in range(min(a[0], b[0])//SIDE, max(a[0], b[0])//SIDE+1):
                    for j in range(min(a[1], b[1])//SIDE, max(a[1], b[1])//SIDE+1):
                        part = clip(a, b, i*SIDE, j*SIDE, SIDE)
                        if part and part[0] != part[1]:
                            groups[ZOOM, i, j].add(tuple(sorted(part)))
    return groups


def chains(edges):
    # Build lines only through simple nodes. Junctions convey no routing information.
    graph = defaultdict(set)
    for a, b in edges:
        graph[a].add(b)
        graph[b].add(a)
    nodes = sorted(graph, key=lambda node: (len(graph[node]) == 2, node))
    junctions = {node for node in nodes if len(graph[node]) != 2}
    for start in nodes:
        while graph[start]:
            path = [start]
            a = start
            while graph[a]:
                b = min(graph[a])
                graph[a].remove(b)
                graph[b].remove(a)
                path.append(b)
                a = b
                if a in junctions:
                    break
            yield path


def road_tile(edges):
    import gzip
    commands = bytearray()
    x = y = 0
    for path in chains(edges):
        for i, (u, v) in enumerate(path):
            if i == 0:
                commands.extend(encode(9))
            elif i == 1:
                commands.extend(encode((len(path)-1)*8+2))
            commands.extend(coordinate(u-x))
            commands.extend(coordinate(v-y))
            x, y = u, v
    feature = field(2, b'\x18\x02' + field(4, commands))
    layer = field(3, b'\x78\x02'+field(1, b'road')+feature+b'\x28'+encode(SIDE))
    return gzip.compress(layer, mtime=0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path, help='Pinned Ontario/tile folder')
    args = parser.parse_args()
    groups = collect(args.folder)
    name = 'roads.pmtiles'
    path = ROOT / 'public/utilities/ontario-outdoors/reference' / name
    path.parent.mkdir(exist_ok=True, parents=True)
    info = {'credit': CREDIT, 'url': SOURCE, 'via': VIA, 'bounds': BOUNDS, 'zoom': ZOOM,
            'cells': len(groups), 'segments': sum(map(len, groups.values()))}
    metadata = {**info, 'name': 'Ontario Road Network · orientation only',
                'vector_layers': [{'id': 'road', 'fields': {}, 'minzoom': ZOOM, 'maxzoom': ZOOM}]}
    keys = sorted(groups, key=lambda p: tile_id(*p))
    write(path, BOUNDS, metadata, ((key, road_tile(groups[key])) for key in keys))
    info.update(bytes=path.stat().st_size, sha256=sha256(path.read_bytes()).hexdigest())
    target = ROOT / 'src/utilities/ontario-outdoors/roads.json'
    target.write_text(json.dumps(info, ensure_ascii=False, indent=2)+'\n', encoding='utf-8', newline='\n')
    print(json.dumps(info))


if __name__ == '__main__':
    main()
