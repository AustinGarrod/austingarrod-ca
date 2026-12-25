import hashlib
import json
import os
import struct
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts' / 'ontario-outdoors'))
import boundaries
import import_fishing
import fishing_editions
import seasons
import shape
import workbook

DATA = import_fishing.DEFAULT_DATA
SQUARE = [[-80., 44.], [-80., 45.], [-79., 45.], [-79., 44.], [-80., 44.]]


class Fishing(unittest.TestCase):
    def test_published_angling_editions(self):
        load = lambda name: json.loads((DATA / (name + '.json')).read_text(encoding='utf8'))
        snapshot, places = load('fishing'), load('waters')
        guide, locations = fishing_editions.compile_editions(snapshot, places)
        self.assertEqual(guide, load('fish/fishing'))
        self.assertEqual(locations, load('fish/waters'))
        self.assertEqual(guide['through'], '2027-12-31')
        self.assertEqual({r['year'] for r in guide['rules']}, {2026, 2027})
        for year in (2026, 2027):
            rules = [r for r in guide['rules'] if r['year'] == year]
            self.assertEqual({r['zone'] for r in rules if r['kind']=='zone'}, {str(i) for i in range(1,21)})
            self.assertFalse(any(r['kind']=='other' for r in rules))
            brook = [r for r in rules if r.get('link','').startswith('b')]
            self.assertEqual(len(brook), 278 if year == 2027 else 0)
        links = {r.get('link') for r in guide['rules']}
        self.assertFalse(set(fishing_editions.SECTIONS) - links)
        for w in locations['waters']:
            self.assertTrue(set(w.get('whole', [])).issubset(set(w['links']) & links), w['id'])
        with self.assertRaises(ValueError):
            fishing_editions.compile_editions(dict(snapshot, sha256='no'), places)

    def test_annual_schedule(self):
        self.assertEqual(seasons.season('First Saturday in July to December 31', 2026),
                         ('open', [['2026-07-04', '2026-12-31']]))
        self.assertEqual(seasons.season('from the day after Labour Day to September 30', 2026),
                         ('open', [['2026-09-08', '2026-09-30']]))
        self.assertEqual(str(seasons.endpoint('family day (ontario)', 2026)), '2026-02-16')
        self.assertEqual(str(seasons.endpoint('Friday before Labour Day'.lower(), 2026)), '2026-09-04')
        self.assertEqual(str(seasons.endpoint('last day in february', 2028)), '2028-02-29')
        self.assertEqual(seasons.season('Fish sanctuary - No fishing from Mar. 5 - May 1', 2026)[0], 'closed')
        self.assertEqual(seasons.season('Closed to night fishing from Sept. 15 - Oct. 31 (hours)', 2026)[0], 'restricted')
        for bad in ['June 31 to July 1', 'October 26 to May 1', 'until further notice', 'x', '5th Saturday in February to June 1']:
            self.assertEqual(seasons.season(bad, 2026), ('unknown', []))

    def test_workbook_never_evaluates_external_references(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / 'instructions.xls'
            with zipfile.ZipFile(file, 'w') as archive:
                archive.writestr('xl/sharedStrings.xml', b'<!DOCTYPE bad><data/>')
            with self.assertRaisesRegex(ValueError, 'DTD'):
                list(workbook.tables(file))

    def test_shipped_extract_has_traceable_rows_and_locations(self):
        fish, locations = [json.loads((DATA / (name+'.json')).read_text(encoding='utf8'))
                           for name in ('fishing','waters')]
        self.assertEqual(fish['sha256'], locations['edition'])
        self.assertEqual(len(fish['rules']), 2728 + 47 + 3)
        self.assertEqual(fish['quality']['addedZoneClosures'], 47)
        self.assertEqual(fish['quality']['addedAuroraTroutSeasons'], 3)
        self.assertEqual(fish['quality']['retiredLimitRows'], [413, 414, 415])
        self.assertEqual(len(fish['quality']['reviewRequired']), 5)
        self.assertEqual(len(locations['waters']), 12850)
        self.assertEqual(sum(map(len, locations['sanctuaries'].values())), 658)
        self.assertEqual(locations['sanctuaries']['s107035793'], [])
        self.assertEqual(fish['quality']['noLocation'], ['w125209216'])
        self.assertEqual(fish['quality']['aggregateFlagMismatch'], 10)
        self.assertEqual(fish['quality']['placesWithoutLinkedRule'], 2067)
        self.assertNotIn('unknown', {r['mode'] for r in fish['rules']})
        for i, sheet in enumerate(list(import_fishing.FIELDS)[1:7], 1):
            rows = sorted(n for r in fish['rules'] if r['id'].startswith(f'fish-2026-{i}-') for n in r['rows'])
            self.assertEqual(rows, list(range(2, fish['sheets'][sheet]+2)), sheet)
        self.assertEqual(len({r['zone'] for r in fish['rules'] if r['kind']=='zone'}), 20)

    @unittest.skipUnless(os.getenv('OUTDOORS_WORKBOOK'), 'Set OUTDOORS_WORKBOOK for source reproduction')
    def test_workbook_matches_catalogue(self):
        book = Path(os.environ['OUTDOORS_WORKBOOK'])
        with tempfile.TemporaryDirectory() as tmp:
            fishing, locations = import_fishing.compile_workbook(book, 2026)
            self.assertEqual(fishing['sha256'], hashlib.sha256(book.read_bytes()).hexdigest())
            for name, value in [('fishing.json',fishing), ('waters.json',locations)]:
                path = Path(tmp)/name
                import_fishing.write(path, value)
                self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),
                                 hashlib.sha256((DATA/name).read_bytes()).hexdigest())
            with self.assertRaisesRegex(ValueError, 'annual edition'):
                import_fishing.compile_workbook(book, 2027)


class Boundaries(unittest.TestCase):
    def test_identifier_normalisation_and_aliases(self):
        self.assertEqual(boundaries.identify('wmu', {'OFFICIAL_N':'WMU 069A-2'})[0], '69A2')
        self.assertEqual(boundaries.identify('fmz', {'FISHERIES_':'03'})[0], '3')
        self.assertEqual(boundaries.identify('fmz', {'FMZ_ID':'20.0'})[0], '20')
        for bad in ['0','21','a','1B','200']:
            with self.assertRaises(ValueError):
                boundaries.identify('fmz', {'ZONE':bad})
        self.assertFalse(boundaries.mapping(DATA,None).get('municipality:hamilton'))
        self.assertEqual(boundaries.mapping(DATA,None)['park:algonquin'], 'park-algonquin')

    def test_shapefile_read_in_place(self):
        def polygon(points):
            data = struct.pack('<I4dIII',5,-80,44,-79,45,1,len(points),0)
            return data + b''.join(struct.pack('<dd',*p) for p in points)
        header = bytearray(100)
        struct.pack_into('>I',header,0,9994)
        struct.pack_into('<I',header,32,5)
        body = polygon(SQUARE)
        struct.pack_into('>I',header,24,(108+len(body))//2)
        db = bytearray(65)
        struct.pack_into('<IHH',db,4,1,65,3)
        db[32:35] = b'FMZ'
        db[43] = ord('N')
        db[48], db[64] = 2, 13
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp)/'areas.zip'
            with zipfile.ZipFile(file,'w') as archive:
                archive.writestr('data/areas.shp',header + struct.pack('>II',1,len(body)//2) + body)
                archive.writestr('data/areas.dbf',db+b' 17')
                archive.writestr('data/areas.prj','GEOGCS["GCS_North_American_1983"]')
            [geo] = list(shape.read_polygons(file))
            feature=boundaries.feature('fmz',geo)
            self.assertEqual(feature['properties']['code'],'17')
            self.assertEqual(feature['bbox'],[-80.,44.,-79.,45.])
            self.assertFalse((Path(tmp)/'data').exists())

    def test_holes_and_missing_shapes_fail_closed(self):
        hole = [[-79.8,44.1],[-79.1,44.15],[-79.2,44.9],[-79.8,44.1]]
        self.assertEqual(len(shape.polygons([SQUARE,hole])[0]),2)
        with self.assertRaises(ValueError):
            shape.polygons([SQUARE[:-1]])
        with self.assertRaises(ValueError):
            shape.polygons([hole])
        with self.assertRaises(ValueError):
            shape.projection('')
        with tempfile.TemporaryDirectory() as tmp:
            feat = {'properties':{'FMZ':'1'},'geometry':{'type':'Polygon','coordinates':[SQUARE]}}
            with self.assertRaisesRegex(ValueError,'twenty'):
                boundaries.build('fmz',[feat],None,{},Path(tmp))
            self.assertFalse((Path(tmp)/'boundaries/fmz.geojson').exists())
            feat['geometry']['coordinates'][0] = [[0.,44.]]*4
            with self.assertRaisesRegex(ValueError,'coordinates'):
                boundaries.feature('fmz',feat)


if __name__ == '__main__':
    unittest.main()
