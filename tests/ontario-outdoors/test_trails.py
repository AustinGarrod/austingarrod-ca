"""Check all named paths against the shipped offline index and tile features."""
from hashlib import sha256
from io import BytesIO
import json
import unittest

from fixture_tiles import maps
import field_archive as pm
import regions
import roads
import trails


class TrailTests(unittest.TestCase):
    def test_reference_tiles_and_search_index(self):
        path = maps.TARGET.parent/'reference/trails.pmtiles'
        info = json.loads((maps.ROOT/'src/utilities/ontario-outdoors/trails.json').read_text('utf-8'))
        self.assertEqual(sha256(path.read_bytes()).hexdigest(),info['sha256'])
        self.assertEqual(path.stat().st_size,info['bytes'])
        with pm.Reader(path) as data:
            self.assertEqual((data.low,data.high),(10,10))
            self.assertEqual(data.metadata['url'],trails.SOURCE)
            labels = data.metadata['trails']
            self.assertEqual(len(labels),6952)
            self.assertEqual(len(labels),info['features'])
            self.assertEqual({t[1] for t in labels},{'on-road','trail','portage','paddling'})
            expected = set()
            for name,kind,record,x,y,w,s,e,n in labels:
                self.assertTrue(w<=x<=e and s<=y<=n)
                expected.add((name,kind,record))
            west,south,east,north = info['bounds']
            i,j = [int(c*2) for c in regions.project(west,north)]
            u,v = [int(c*2) for c in regions.project(east,south)]
            actual = set()
            cells = 0
            for x in range(i,u+1):
                for y in range(j,v+1):
                    content = data.tile(10,x,y)
                    if not content:
                        continue
                    cells += 1
                    raw = pm.expand(content,data.compression)
                    layer = list(roads.fields(dict(roads.fields(raw))[3]))
                    self.assertEqual(dict(layer)[1],b'trail')
                    self.assertEqual(dict(layer)[5],roads.SIDE)
                    self.assertEqual([v for t,v in layer if t==3],[b'name',b'kind'])
                    strings = [dict(roads.fields(v))[1].decode() for t,v in layer if t==4]
                    for t,raw in layer:
                        if t!=2:
                            continue
                        feature = dict(roads.fields(raw))
                        self.assertEqual(feature[3],2)
                        tags = BytesIO(feature[2])
                        self.assertEqual(pm.number(tags),0)
                        name = strings[pm.number(tags)]
                        self.assertEqual(pm.number(tags),1)
                        kind = strings[pm.number(tags)]
                        self.assertFalse(tags.read(1))
                        self.assertTrue(feature[4])
                        actual.add((name,kind,feature[1]))
            self.assertEqual(cells,info['cells'])
            self.assertEqual(actual,expected)

    def test_import_allowlist_and_turns(self):
        source = [[-78.12,44.5],[-78.12,44.5],[-78.10,44.5],[-78.09,44.5],[-78.09,44.8]]
        row = {'properties':{'TRAIL_NAME':'Sample','TRAIL_USE':'Portage','ON_ROAD_FLG':'No',
                             'DESCRIPTION':'Do not import this'},
               'geometry':{'type':'LineString','coordinates':source}}
        item = trails.extract(row)
        self.assertEqual(item['properties'],{'name':'Sample','kind':'portage'})
        self.assertEqual(item['geometry']['coordinates'],[[source[0],source[3],source[-1]]])
        with self.assertRaises(ValueError):
            trails.simplify([[-78,44],[-65,43]])
