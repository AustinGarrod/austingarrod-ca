"""Audit every optional regional terrain tile without the original raster."""
from hashlib import sha256
from io import BytesIO
import json
import unittest

from fixture_tiles import maps
import field_archive as pm
import regions
import relief
import roads


class ReliefTests(unittest.TestCase):
    def test_regional_land_contours(self):
        path=maps.TARGET.parent/'reference/relief.pmtiles'
        info=json.loads((maps.ROOT/'src/utilities/ontario-outdoors/relief.json').read_bytes())
        self.assertEqual(sha256(path.read_bytes()).hexdigest(),info['sha256'])
        self.assertEqual(path.stat().st_size,info['bytes'])
        self.assertEqual(info['step'],100)
        west,south,east,north=info['bounds']
        i,j=[int(c/4) for c in regions.project(west,north)]
        u,v=[int(c/4) for c in regions.project(east,south)]
        levels=set()
        count=0
        with pm.Reader(path) as data:
            self.assertEqual((data.low,data.high),(7,7))
            self.assertEqual(data.metadata['via'],relief.VIA)
            self.assertEqual(data.metadata['credit'],relief.CREDIT)
            for x in range(i,u+1):
                for y in range(j,v+1):
                    tile=data.tile(7,x,y)
                    if not tile:
                        continue
                    count+=1
                    raw=pm.expand(tile,data.compression)
                    lines,labels=[list(roads.fields(x)) for tag,x in roads.fields(raw) if tag==3]
                    self.assertEqual(dict(labels)[1],b'relief-label')
                    layer=lines
                    self.assertEqual(dict(layer)[1],b'relief')
                    self.assertEqual(dict(layer)[5],roads.SIDE)
                    self.assertEqual([v for t,v in layer if t==3],[b'name',b'kind'])
                    strings=[dict(roads.fields(v))[1].decode() for t,v in layer if t==4]
                    for t,raw in layer:
                        if t!=2:
                            continue
                        feature=dict(roads.fields(raw))
                        self.assertEqual(feature[3],2)
                        self.assertTrue(feature[4])
                        level=feature[1]
                        self.assertIn(level,relief.LEVELS)
                        levels.add(level)
                        tags=BytesIO(feature[2])
                        self.assertEqual(pm.number(tags),0)
                        self.assertEqual(strings[pm.number(tags)],str(level)+' m')
                        self.assertEqual(pm.number(tags),1)
                        self.assertEqual(strings[pm.number(tags)],'index' if level%200==0 else 'level')
                        self.assertFalse(tags.read(1))
        self.assertEqual(count,info['cells'])
        self.assertEqual(levels,{100,200,300,400,500,600})
