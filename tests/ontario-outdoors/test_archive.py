"""Exercise the portable cutter without network access or third-party tile binaries."""
import gzip
import io
import json
import struct
import tempfile
import unittest
from pathlib import Path
from fixture_tiles import archive, BOX, maps
import field_archive as pm
import regions
import terrain
import readiness

try:
    import numpy as np
    import contourpy
    from PIL import Image
    ELEVATION = True
except ImportError:
    ELEVATION = False


def region():
    x,y = [int(t) for t in regions.project(BOX[0],BOX[1])]
    w,n = regions.invert(x,y)
    e,s = regions.invert(x+1,y+1)
    return {'id':f'on-9-{x}-{y}', 'name':'Test terrain','bounds':[round(v,7) for v in [w,s,e,n]]}, x,y


def grade():
    ramp = np.zeros((512,512,3),dtype=np.uint8)
    # 100.0–227.75 m, 25 cm elevation per sample, uncompressed RGB values.
    ramp[:,:,0] = 128
    ramp[:,:,1] = 100 + np.arange(512)//4
    ramp[:,:,2] = (np.arange(512)%4)*64
    buf = io.BytesIO()
    Image.fromarray(ramp).save(buf,format='WEBP',lossless=True)
    return buf.getvalue()


def simulated(folder, heights):
    area,x,y = region()
    base = bytearray(archive('base'))
    struct.pack_into('<4i',base,102,*(round(t*1e7) for t in area['bounds']))
    (folder/'base.pmtiles').write_bytes(base)
    spec = {'schema':'protomaps','date':'2026-01-01','file':'base.pmtiles','maxZoom':14,
            'extract':'tiles','attribution':'Synthetic data for tests','license':'https://example.org/fixture'}
    setup = {'schema':1,'regions':[area],'base':spec}
    if heights:
        data = grade()
        pm.write(folder/'height.pmtiles',area['bounds'],{},
                 ((pos,data) for pos in pm.tiles(x,y,9,12)),pm.WEBP,pm.RAW)
        setup['contours'] = dict(spec,schema='contours',file='height.pmtiles',maxZoom=12,extract='terrarium')
    cfg = folder/'example.json'
    cfg.write_text(json.dumps(setup),encoding='utf8')
    return maps.stage(cfg, folder)


class ArchiveTest(unittest.TestCase):
    def test_hilbert_index(self):
        self.assertEqual([pm.tile_id(1,x,y) for x,y in [(0,0),(0,1),(1,1),(1,0)]],[1,2,3,4])
        order=[(0,0),(1,0),(1,1),(0,1),(0,2),(0,3),(1,3),(1,2),
               (2,2),(2,3),(3,3),(3,2),(3,1),(2,1),(2,0),(3,0)]
        self.assertEqual([pm.tile_id(2,x,y) for x,y in order],list(range(5,21)))
        self.assertEqual(len(list(pm.tiles(142,185,9,14))),1365)

    def test_malformed_inputs_rejected(self):
        for raw in [b'\x80',b'\xff'*11,b'\0',b'\1\1\1\1\0',b'\1\1\1\0\1',b'\1\1\1\1\1\1']:
            with self.assertRaises(ValueError):
                pm.decode_directory(raw)
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'short.pmtiles'
            path.write_bytes(archive('base')[:-1])
            with self.assertRaises(ValueError):
                pm.Reader(path)

    def test_cutter_handles_real_directory_run_and_no_external_commands(self):
        with tempfile.TemporaryDirectory() as d:
            folder=Path(d)
            index=simulated(folder,False)
            pack=index['packs'][0]
            area,x,y=region()
            self.assertEqual((pack['minZoom'],pack['maxZoom']),(9,14))
            self.assertEqual(pack['bounds'],area['bounds'])
            with pm.Reader(folder/'ontario-map-files'/(pack['sha256']+'.pmtiles')) as reader:
                self.assertIn(b'Fixture path',gzip.decompress(reader.tile(9,x,y)))
                self.assertIsNone(reader.tile(9,x+1,y))
            self.assertIn('Test tiles may never be published',readiness.archive_checks(folder,index,False))

    def test_leaf_indexes_deduplication_and_random_access(self):
        from random import Random
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'leaves.pmtiles'
            rng=Random(13)
            ids=rng.sample(range(1<<24),7800)
            coords=sorted(((12,n%4096,n//4096) for n in ids),key=lambda p:pm.tile_id(*p))
            vals={p:rng.randbytes(rng.randint(8,44)) for p in coords}
            vals[coords[-1]]=vals[coords[0]]
            pm.write(path,BOX,{},vals.items(),compression=pm.RAW)
            with pm.Reader(path) as reader:
                self.assertTrue(reader.ll)
                for pos in coords[::103]+[coords[-1]]:
                    self.assertEqual(reader.tile(*pos),vals[pos])

    @unittest.skipUnless(ELEVATION,'Optional elevation dependencies are unavailable')
    def test_seamless_vertices_webp_and_contours(self):
        tile=terrain.decode(grade())
        self.assertAlmostEqual(tile[10,511],227.75)
        grid=terrain.vertices(lambda z,x,y:tile+x*20+y*15,9,140,178)
        east=terrain.vertices(lambda z,x,y:tile+x*20+y*15,9,141,178)
        south=terrain.vertices(lambda z,x,y:tile+x*20+y*15,9,140,179)
        np.testing.assert_array_equal(grid[:,-1],east[:,0])
        np.testing.assert_array_equal(grid[-1],south[0])
        with self.assertRaises(ValueError):
            terrain.vertices(lambda *pos:None,9,142,185)
        with tempfile.TemporaryDirectory() as d:
            folder=Path(d)
            index=simulated(folder,True)
            pack=index['packs'][1]
            _,x,y=region()
            with pm.Reader(folder/'ontario-map-files'/(pack['sha256']+'.pmtiles')) as reader:
                self.assertEqual((reader.low,reader.high),(9,12))
                self.assertIn(b'contour',gzip.decompress(reader.tile(12,x*8,y*8)))
                self.assertIn(b'ele',gzip.decompress(reader.tile(9,x,y)))
