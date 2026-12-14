"""Synthetic tiles for local rendering tests. The release tools must never publish them."""
import gzip
import json
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts/ontario-outdoors'))
import maps

BOX = [-79.91, 44.25, -79.85, 44.29]
SQUARE = [(0, 0), (4096, 0), (4096, 4096), (0, 4096)]


def number(n):
    return (bytes([(n & 127) | 128]) + number(n >> 7)) if n >= 128 else bytes([n])


def blob(field, value):
    if isinstance(value, str):
        value = value.encode()
    return number(field * 8 + 2) + number(len(value)) + value


def zig(n):
    return number((n << 1) ^ (n >> 31))


def feature(fid, kind, points, tags):
    x, y = points[0]
    geometry = number(9) + zig(x) + zig(y)
    if len(points) > 1:
        geometry += number(8 * (len(points)-1) + 2)
        for px, py in points[1:]:
            geometry += zig(px-x) + zig(py-y)
            x, y = px, py
        if kind == 3:
            geometry += number(15)
    return blob(2, b'\x08' + number(fid) + blob(2, bytes(tags)) + b'\x18' + number(kind) + blob(4, geometry))


def layer(name, items):
    keys, values = [], []
    result = b'\x78\x02' + blob(1, name)
    for i, (kind, shape, fields) in enumerate(items):
        tags = []
        for k, v in fields.items():
            if k not in keys:
                keys.append(k)
            if v not in values:
                values.append(v)
            tags.extend([keys.index(k), values.index(v)])
        result += feature(i+1, kind, shape, tags)
    for k in keys:
        result += blob(3, k)
    for v in values:
        result += blob(4, blob(1, v))
    return blob(3, result + b'\x28' + number(4096)), {'id': name, 'fields': {k: 'String' for k in keys}}


def archive(kind):
    examples = {
        'earth': [(3, SQUARE, {'kind': 'earth'})],
        'landuse': [(3, [(0, 0), (2400, 0), (500, 3000)], {'kind': 'forest'})],
        'roads': [(2, [(0, 1840), (4096, 1940)], {'kind': 'major_road', 'name': 'Fixture road'}),
                  (2, [(0, 1000), (4096, 770)], {'kind': 'rail', 'name': 'Fixture railway'}),
                  (2, [(2200, 0), (2200, 4096)], {'kind': 'path', 'name': 'Fixture path'})],
        'places': [(1, [(1600, 1500)], {'name': 'TEST ONLY'})],
        'water': [(3, [(2900, 0), (4096, 0), (4096, 4096), (2900, 4096)], {'kind': 'lake'}),
                  (2, [(0, 3000), (2900, 3000)], {'kind': 'stream'})],
    } if kind == 'base' else {
        'contour': [(2, [(0, 400), (4096, 1500)], {'ele': '250'})],
    }
    layers = [layer(name, items) for name, items in examples.items()]
    tile = gzip.compress(b''.join(x[0] for x in layers), mtime=0)
    metadata = gzip.compress(json.dumps({'vector_layers': [x[1] for x in layers]}).encode(), mtime=0)
    count = (4**15 - 1)//3
    directory = gzip.compress(b'\x01\x00' + number(count) + number(len(tile)) + b'\x01', mtime=0)
    offset = 127 + len(directory)
    header = bytearray(b'PMTiles\x03' + bytes(119))
    struct.pack_into('<11Q', header, 8, 127, len(directory), offset, len(metadata),
                     0, 0, offset + len(metadata), len(tile), count, 1, 1)
    header[96:102] = bytes([1, 2, 2, 1, 0, 14])
    struct.pack_into('<4iBii', header, 102, *(round(n*1e7) for n in BOX), 12, -798800000, 442700000)
    return header + directory + metadata + tile


def fixture(folder):
    result = {'schema': 1, 'packs': [], 'regions': []}
    region = {'name': 'Test terrain', 'id': 'test-fixture', 'bounds': BOX}
    result['regions'].append(region)
    folder.mkdir(parents=True, exist_ok=True)
    for kind in ('base', 'contours'):
        file = folder / (kind + '.pmtiles')
        file.write_bytes(archive(kind))
        spec = {'schema': 'protomaps' if kind == 'base' else kind, 'date': '2026-01-01',
                'attribution': 'Synthetic data for tests', 'license': 'https://example.org/fixture'}
        pack = maps.descriptor(file, spec, kind, folder)
        result['packs'].append(pack)
        region[kind] = pack['sha256']
    return result


if __name__ == '__main__':
    target = Path(sys.argv[1]).resolve()
    if not ((ROOT / 'tmp') in target.parents or (ROOT / 'output') in target.parents):
        raise ValueError('Fixture output must be in tmp or output')
    if '--native' in sys.argv:
        from test_archive import ELEVATION, simulated
        if ELEVATION:
            result = simulated(target, True)
            # Frame a close-up inside this tile-aligned area. Keep its archive bounds intact.
            result['regions'][0]['bounds'] = BOX
            for pack in result['packs']:
                name = pack['sha256']+'.pmtiles'
                (target/'ontario-map-files'/name).replace(target/name)
            print(json.dumps(result))
            sys.exit(0)
    print(json.dumps(fixture(target)))
