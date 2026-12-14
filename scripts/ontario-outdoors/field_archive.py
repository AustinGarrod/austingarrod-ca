"""Local PMTiles v3 reader and tile-aligned regional writer.

Only uncompressed/gzipped directories and MVT or Terrarium WebP inputs are
supported. Read individual tiles from a local release or Ontario cutout.
See https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
"""
from bisect import bisect_right
from functools import lru_cache
from gzip import compress, GzipFile
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import struct
import tempfile
from maps import covers, require

MVT, WEBP = 1, 4
RAW, GZIP = 1, 2
LIMIT = 16 * 1024 * 1024


def tile_id(z, x, y):
    """Depth then Hilbert order in the XYZ pyramid."""
    n = 1 << z
    require(0 <= z <= 26 and 0 <= x < n and 0 <= y < n, 'Invalid tile coordinates')
    result = (n * n - 1) // 3
    side = n // 2
    while side:
        right, bottom = int(bool(x & side)), int(bool(y & side))
        result += side * side * ((3 * right) ^ bottom)
        if not bottom:
            if right:
                x, y = n-1-x, n-1-y
            x, y = y, x
        side //= 2
    return result


def encode(n):
    require(0 <= n < (1 << 64), 'Invalid varint')
    b = bytearray()
    while n > 127:
        b.append((n & 127) | 128)
        n >>= 7
    b.append(n)
    return bytes(b)


def number(stream):
    value = 0
    for shift in range(0, 70, 7):
        b = stream.read(1)
        require(b, 'Truncated varint')
        value |= (b[0] & 127) << shift
        if b[0] < 128 and value < (1 << 64):
            return value
    raise ValueError('Invalid varint')


def expand(data, fmt):
    require(fmt in (RAW, GZIP) and 0 < len(data) <= LIMIT, 'Unsupported compression or size')
    if fmt == GZIP:
        with GzipFile(fileobj=BytesIO(data)) as source:
            data = source.read(LIMIT + 1)
    require(0 < len(data) <= LIMIT, 'Invalid decompressed size')
    return data


def decode_directory(data):
    stream = BytesIO(data)
    size = number(stream)
    require(0 < size <= min(500000, len(data)//4), 'Invalid tile directory')
    keys, key = [], 0
    for _ in range(size):
        key += number(stream)
        require(not keys or key > keys[-1], 'Unsorted tile directory')
        keys.append(key)
    runs = [number(stream) for _ in keys]
    lengths = [number(stream) for _ in keys]
    rows, end = [], 0
    for run, length in zip(runs, lengths):
        offset = number(stream)
        require(length and (rows or offset), 'Invalid tile entry')
        start = end if not offset else offset-1
        rows.append((run, start, length))
        end = start + length
    require(not stream.read(1), 'Trailing directory data')
    return keys, rows


def directory(entries):
    ids = bytearray(encode(len(entries)))
    runs, lengths, offsets = bytearray(), bytearray(), bytearray()
    previous, end = 0, -1
    for key, run, start, count in entries:
        ids.extend(encode(key - previous))
        previous = key
        runs.extend(encode(run))
        lengths.extend(encode(count))
        offsets.extend(encode(0 if start == end else start + 1))
        end = start + count
    return compress(bytes(ids + runs + lengths + offsets), mtime=0)


class Reader:
    def __init__(self, filename):
        self.file = Path(filename).open('rb')
        try:
            self.size = self.file.seek(0, 2)
            header = self._bytes(0, 127)
            require(header[:8] == b'PMTiles\x03', 'Expected PMTiles v3')
            self.internal, self.compression, self.kind, self.low, self.high = header[97:102]
            require(self.kind in (MVT, WEBP) and self.compression in (RAW, GZIP)
                    and self.low <= self.high <= 26, 'Unsupported source edition')
            self.bounds = [k/1e7 for k in struct.unpack_from('<4i', header, 102)]
            root, rl, meta, ml, self.leaves, self.ll, self.start, self.length = struct.unpack_from('<8Q', header, 8)
            require(root >= 127 and root + rl <= 16384 and self.start >= 127
                    and self.start + self.length <= self.size and self.leaves + self.ll <= self.size,
                    'PMTiles sections outside the input')
            self.metadata = json.loads(expand(self._bytes(meta, ml), self.internal))
            self._directory = lru_cache(maxsize=16)(self._load)
            self.root = self._directory(root, rl)
        except BaseException:
            self.file.close()
            raise

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self._directory.cache_clear()
        self.file.close()

    def _bytes(self, pos, length):
        require(0 <= pos and 0 < length <= LIMIT and pos + length <= self.size, 'Read outside archive')
        self.file.seek(pos)
        raw = self.file.read(length)
        require(len(raw) == length, 'Archive changed during read')
        return raw

    def _load(self, start, count):
        return decode_directory(expand(self._bytes(start, count), self.internal))

    def tile(self, z, x, y):
        key = tile_id(z, x, y)
        if not self.low <= z <= self.high:
            return None
        keys, rows = self.root
        for _ in range(4):
            pos = bisect_right(keys, key) - 1
            if pos < 0:
                return None
            run, offset, size = rows[pos]
            if run:
                if key >= keys[pos] + run:
                    return None
                require(offset + size <= self.length, 'Invalid tile offset')
                return self._bytes(self.start + offset, size)
            require(offset + size <= self.ll, 'Invalid leaf offset')
            keys, rows = self._directory(self.leaves + offset, size)
        raise ValueError('Deep or circular PMTiles directory')


def tiles(x, y, low, high):
    """Iterate descendants of a zoom-nine download area with no edge rounding."""
    for z in range(low, high+1):
        scale = 1 << (z-9)
        yield from sorted(((z, col, row) for col in range(x*scale,(x+1)*scale)
                           for row in range(y*scale,(y+1)*scale)),key=lambda p: tile_id(*p))


def write(path, bounds, metadata, payloads, kind=MVT, compression=GZIP):
    """Stream compressed tiles into a clustered archive, writing one copy per distinct tile."""
    unique, entries = {}, []
    count, length, prev = 0, 0, -1
    low, high = 26, 0
    with tempfile.TemporaryFile(dir=path.parent) as spool:
        for (z,x,y), data in payloads:
            if data is None:
                continue
            key = tile_id(z,x,y)
            require(key > prev and 0 < len(data) <= LIMIT, 'Bad tile order or size')
            low, high = min(z,low), max(z,high)
            digest = sha256(data).digest()
            if digest not in unique:
                spool.write(data)
                unique[digest] = length
                length += len(data)
            start = unique[digest]
            if entries and prev+1 == key and entries[-1][2] == start:
                entries[-1][1] += 1
            else:
                entries.append([key,1,start,len(data)])
            prev, count = key, count+1
        require(count, 'No tiles in area')
        leaves = bytearray()
        root = directory(entries)
        if len(root) + 127 > 16384:
            pointers = []
            for i in range(0,len(entries),512):
                leaf = directory(entries[i:i+512])
                pointers.append([entries[i][0],0,len(leaves),len(leaf)])
                leaves.extend(leaf)
            root = directory(pointers)
        require(len(root) + 127 <= 16384, 'Regional archive exceeds root limit')
        detail = compress(json.dumps(metadata, separators=(',',':'),sort_keys=True).encode(),mtime=0)
        header = bytearray(b'PMTiles\x03'+bytes(119))
        m, d = 127+len(root), 127+len(root)+len(detail)
        struct.pack_into('<11Q',header,8,127,len(root),m,len(detail),d,len(leaves),
                         d+len(leaves),length,count,len(entries),len(unique))
        header[96:102] = bytes([1,GZIP,compression,kind,low,high])
        w, s, e, n = (round(t*1e7) for t in bounds)
        struct.pack_into('<4iBii',header,102,w,s,e,n,low,(w+e)//2,(s+n)//2)
        with path.open('wb') as stage:
            for data in (header,root,detail,leaves):
                stage.write(data)
            spool.seek(0)
            while data := spool.read(4*1024*1024):
                stage.write(data)


def crop(source, area, x, y, target, high):
    require(source.kind == MVT and source.low <= 9 <= high <= source.high and covers(source.bounds, area),
            'Provide an MVT source covering the whole area at the requested zoom range')
    def stream():
        for pos in tiles(x,y,9,high):
            data = source.tile(*pos)
            if data:
                expand(data,source.compression)
            yield pos, data
    write(target, area, {'vector_layers':source.metadata['vector_layers']}, stream(), compression=source.compression)
