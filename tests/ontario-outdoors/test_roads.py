"""Offline road reference. Check the shipped archive independently of the optional input."""
from hashlib import sha256
from itertools import pairwise
import json
import unittest

from fixture_tiles import maps
import field_archive as pm
import regions
import roads


class RoadTests(unittest.TestCase):
    def test_reference(self):
        path = maps.TARGET.parent/'reference/roads.pmtiles'
        meta = json.loads((maps.ROOT/'src/utilities/ontario-outdoors/roads.json').read_text('utf-8'))
        self.assertEqual(sha256(path.read_bytes()).hexdigest(), meta['sha256'])
        self.assertEqual(path.stat().st_size, meta['bytes'])
        with pm.Reader(path) as data:
            self.assertEqual((data.low, data.high), (9, 9))
            self.assertEqual(data.metadata['url'], roads.SOURCE)
            self.assertEqual(data.metadata['cells'], 314)
            self.assertEqual(data.metadata['segments'], 1101018)
            for lon, lat in [(-78.97,44.12), (-75.69,45.42), (-94.49,49.77), (-78.44,45.6), (-89.25,48.38)]:
                i,j = map(int,regions.project(lon,lat))
                raw = pm.expand(data.tile(9,i,j),data.compression)
                layer = dict(roads.fields(dict(roads.fields(raw))[3]))
                self.assertEqual(layer[1], b'road')
                self.assertEqual(layer[5], roads.SIDE)
                self.assertEqual(set(layer), {1,2,5,15},'Source attributes must not travel with road lines')
                feature = dict(roads.fields(layer[2]))
                self.assertEqual(set(feature),{3,4})
                self.assertEqual(feature[3],2)
                rows = list(roads.paths(feature[4]))
                self.assertTrue(rows)
                self.assertTrue(all(0 <= v <= roads.SIDE for row in rows for point in row for v in point))

    def test_clipping_and_network_junctions(self):
        self.assertEqual(roads.clip((-5,5), (20,5), 0,0,10), ((0,5),(10,5)))
        self.assertIsNone(roads.clip((0,0), (4,4), 5,5,10))
        source = {((0,0),(0,1)), ((0,1),(0,2)), ((0,2),(0,3)), ((0,2),(1,2)),
                  ((4,0),(4,1)), ((4,1),(5,0)), ((4,0),(5,0))}
        result = list(roads.chains(source))
        self.assertEqual(source, {tuple(sorted(segment)) for path in result for segment in pairwise(path)})
        self.assertTrue(all((0,2) not in line[1:-1] for line in result))
        self.assertTrue(any(path[0]==path[-1] for path in result))
