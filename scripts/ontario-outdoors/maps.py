"""Stage same-origin PMTiles archives and a content-addressed regional catalogue."""
import argparse
import datetime as dt
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tempfile
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]
TARGET = ROOT / 'public/utilities/ontario-outdoors/maps.json'
CHUNK = 4 * 1024 * 1024
METADATA_MAX = 8 * 1024 * 1024
LAYERS = {
    'protomaps': {'roads', 'earth', 'landuse', 'places', 'water'},
    'openmaptiles': {'waterway', 'transportation', 'transportation_name', 'water',
                     'place', 'landcover', 'water_name'},
    'contours': {'contour'},
}
ID = re.compile(r'[a-z0-9][a-z0-9-]{0,59}')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def valid_box(bounds):
    if (not isinstance(bounds, list) or len(bounds) != 4 or
            not all(type(n) in (int, float) for n in bounds)):
        return False
    w, s, e, n = bounds
    return -105 <= w < e <= -68 and 39 <= s < n <= 60 and w < -74 and e > -96 and n > 41 and s < 57


def covers(container, target):
    return (container[0] <= target[0] + 0.000001 and container[1] <= target[1] + 0.000001
            and container[2] >= target[2] - 0.000001 and container[3] >= target[3] - 0.000001)


def read_header(stream, size, schema):
    header = stream.read(127)
    require(len(header) == 127 and header[:8] == b'PMTiles\x03', 'Expected a PMTiles v3 archive')
    internal, tiles, tile_type, low, high = header[97:102]
    require(tile_type == 1 and internal in (1, 2) and tiles in (1, 2), 'Use vector tiles with gzip or no compression')
    require(0 <= low <= high <= 22 and high >= (11 if schema == 'contours' else 14),
            'Insufficient detail for this map')
    bounds = [n / 1e7 for n in struct.unpack_from('<4i', header, 102)]
    require(valid_box(bounds), 'Use a regional archive that overlaps Ontario')
    directory, dl, metadata, ml, leaves, ll, data, length, addressed, entries, contents = struct.unpack_from(
        '<11Q', header, 8)
    require(dl and directory + dl <= 16384 and ml and ml <= METADATA_MAX and length and
            0 < contents <= entries <= addressed, 'Missing tile data or invalid root directory')
    segments = sorted((offset, offset + count) for offset, count in
                      [(directory, dl), (metadata, ml), (leaves, ll), (data, length)] if count)
    last = 127
    for start, end in segments:
        require(last <= start < end <= size, 'Invalid PMTiles section offsets')
        last = end
    stream.seek(metadata)
    buf = stream.read(ml)
    if internal == 2:
        with gzip.GzipFile(fileobj=io.BytesIO(buf)) as g:
            buf = g.read(METADATA_MAX + 1)
    require(len(buf) <= METADATA_MAX, 'Metadata too large')
    vector = json.loads(buf)['vector_layers']
    layers = {layer['id']: layer.get('fields', {}) for layer in vector}
    missing = LAYERS[schema] - set(layers)
    require(not missing, 'Missing map layers ' + ', '.join(sorted(missing)))
    for layer, field in {'protomaps': [('roads', 'kind'), ('places', 'name')],
                         'openmaptiles': [('transportation', 'class'), ('place', 'name')],
                         'contours': [('contour', 'ele')]}[schema]:
        require(field in layers[layer], layer + ' needs the ' + field + ' property')
    return {'bounds': bounds, 'minZoom': low, 'maxZoom': high}


def descriptor(path, spec, kind, out):
    """Hash exactly the bytes staged for upload. No private source paths enter the catalogue."""
    schema = spec['schema']
    require(schema in LAYERS and (kind == 'contours') == (schema == 'contours'), 'Invalid map schema')
    when = dt.date.fromisoformat(spec['date'])
    require(when <= dt.date.today(), 'Incorrect map edition')
    credit, url = spec['attribution'].strip(), urlsplit(spec['license'])
    require(credit and len(credit) <= 300 and '<' not in credit and '>' not in credit and
            url.scheme == 'https' and url.hostname and not url.username and not url.password,
            'Supply plain-text attribution and an HTTPS licence link')
    size = path.stat().st_size
    digest = hashlib.sha256()
    chunks = []
    out.mkdir(parents=True, exist_ok=True)
    with path.open('rb') as source:
        header = read_header(source, size, schema)
        source.seek(0)
        with tempfile.NamedTemporaryFile(dir=out, delete=False, suffix='.partial') as handle:
            temp = Path(handle.name)
        try:
            with temp.open('wb') as stage:
                while part := source.read(CHUNK):
                    stage.write(part)
                    chunks.append(hashlib.sha256(part).hexdigest())
                    digest.update(part)
            require(temp.stat().st_size == size, 'The archive changed while staging')
            target = out / (digest.hexdigest() + '.pmtiles')
            temp.replace(target)
        finally:
            temp.unlink(missing_ok=True)
    return dict(header, kind=kind, bytes=size, sha256=digest.hexdigest(), chunkBytes=CHUNK,
                chunks=chunks, date=when.isoformat(), schema=schema, attribution=credit, license=url.geturl())


def archive(source, spec, area, kind, out, cli):
    require(source.is_file() and source.suffix == '.pmtiles', 'Missing local archive for ' + area['id'])
    with tempfile.TemporaryDirectory(dir=out) as temp:
        mode = spec.get('extract',False)
        if mode in ('tiles','terrarium'):
            import field_archive
            import regions
            match = re.fullmatch(r'on-9-(\d{1,3})-(\d{1,3})', area['id'])
            require(match, 'Use the Ontario download grid for native extraction')
            x,y = map(int,match.groups())
            w,n = regions.invert(x,y)
            e,s = regions.invert(x+1,y+1)
            box = [w,s,e,n]
            require(covers(box,area['bounds']) and covers(area['bounds'],box),'Grid cell does not match bounds')
            source_file = Path(temp)/'region.pmtiles'
            with field_archive.Reader(source) as reader:
                if mode == 'terrarium':
                    import terrain
                    require(kind=='contours','Elevation is a separate layer')
                    terrain.contours(reader,area['bounds'],x,y,source_file)
                else:
                    high = spec.get('maxZoom',14)
                    require(type(high) is int and 11 <= high <= 16, 'Unsupported maximum zoom')
                    field_archive.crop(reader,area['bounds'],x,y,source_file,high)
            with field_archive.Reader(source_file) as reader:
                require(reader.low==9 and reader.high==spec.get('maxZoom',14),'Incomplete zoom coverage')
                for pos in field_archive.tiles(x,y,reader.low,reader.high):
                    tile=reader.tile(*pos)
                    if tile is not None:
                        field_archive.expand(tile, reader.compression)
        elif mode is True:
            source_file = Path(temp) / 'region.pmtiles'
            box = ','.join(map(str, area['bounds']))
            zoom = spec.get('maxZoom', 14)
            require(type(zoom) is int and 11 <= zoom <= 16, 'Use a maximum zoom of 11 to 16')
            subprocess.run([cli, 'extract', str(source), str(source_file), '--bbox=' + box,
                            '--maxzoom=' + str(zoom)], check=True)
        elif mode is False:
            source_file = source
        else:
            raise ValueError('Unknown extraction mode')
        if isinstance(mode,bool):
            subprocess.run([cli, 'verify', str(source_file)], check=True)
        result = descriptor(source_file, spec, kind, out)
        require(covers(result['bounds'], area['bounds']), 'Incomplete coverage of ' + area['name'])
        return result


def stage(config, dest, cli='pmtiles'):
    spec = json.loads(config.read_text(encoding='utf-8-sig'))
    require(spec.get('schema') == 1 and spec.get('regions'), 'No regions configured')
    packs, regions = {}, {}
    out = dest / 'ontario-map-files'
    out.mkdir(parents=True, exist_ok=True)
    for area in spec['regions']:
        key = area['id']
        require(ID.fullmatch(key) and key not in regions and valid_box(area['bounds'])
                and 0 < len(area['name'].strip()) <= 120, 'Invalid region ' + key)
        region = regions[key] = {'id': key, 'name': area['name'].strip(), 'bounds': area['bounds']}
        if area.get('zones'):
            zones = area['zones']
            require(isinstance(zones,list) and len(zones)<=171 and all(
                isinstance(text,str) and re.fullmatch(r'(FMZ|WMU) [1-9]\d?[A-E]?[1-3]?',text)
                for text in zones), 'Invalid zone list for '+key)
            region['zones'] = sorted(set(zones))
        for kind in ['base', 'contours']:
            layer = area.get(kind, spec.get(kind))
            if not layer and kind == 'contours':
                continue
            require(layer, 'Missing a basemap for ' + key)
            item = archive((config.parent / layer['file']).resolve(), layer, area, kind, out, cli)
            sha = item['sha256']
            require(sha not in packs or packs[sha] == item, 'Conflicting archive attribution or type')
            packs[sha] = item
            region[kind] = sha
    shutil.copyfile(Path(__file__).with_name('maps.htaccess'), out / '.htaccess')
    index = {'schema': 1, 'regions': list(regions.values()), 'packs': list(packs.values())}
    temporary = dest / 'maps.json.next'
    temporary.write_bytes((json.dumps(index, ensure_ascii=False, separators=(',', ':')) + '\n').encode())
    temporary.replace(dest / 'maps.json')
    return index


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('config', type=Path, help='Regional source configuration')
    parser.add_argument('--out', type=Path, default=ROOT / 'output/ontario-outdoors/uploads')
    parser.add_argument('--cli', default='pmtiles', help='Local go-pmtiles executable')
    args = parser.parse_args()
    folder = args.out.resolve()
    require(not any(folder == ROOT / name or ROOT / name in folder.parents for name in ('dist', 'public')),
            'Stage archives outside the public site and verify capacity before publishing')
    result = stage(args.config.resolve(), folder, args.cli)
    print(f"{len(result['regions'])} areas, {len(result['packs'])} files, "
          f"{sum(p['bytes'] for p in result['packs']):,} bytes. Run the HostPapa checks before publishing maps.json.")
