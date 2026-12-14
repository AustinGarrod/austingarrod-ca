import hashlib
from datetime import datetime, timezone
import io
from math import floor
import tempfile
import unittest
from unittest.mock import MagicMock, patch
from pathlib import Path
from fixture_tiles import archive, fixture, maps
import readiness
import regions


class Maps(unittest.TestCase):
    def test_remote_ranges_use_only_the_verified_origin_and_bytes(self):
        pack = {'sha256': 'a' * 64, 'chunkBytes': 3, 'bytes': 7,
                'chunks': [hashlib.sha256(part).hexdigest() for part in [b'abc', b'def', b'g']]}

        def reply(content, span, status=206):
            response = MagicMock()
            response.__enter__.return_value = response
            response.status = status
            response.headers = {'Content-Range': 'bytes ' + span + '/7'}
            response.read.return_value = content
            return response

        client = MagicMock()
        client.getresponse.side_effect = [ConnectionResetError(), reply(b'abc', '0-2'), reply(b'g', '6-6')]
        with patch.object(readiness.time, 'sleep'):
            readiness.probe(pack, client)
        client.close.assert_called_once()
        self.assertEqual([c.kwargs['headers']['Range'] for c in client.request.call_args_list],
                         ['bytes=0-2', 'bytes=0-2', 'bytes=6-6'])
        self.assertEqual(client.request.call_args.args, ('GET', '/ontario-map-files/'+'a'*64+'.pmtiles'))
        for bad in [reply(b'abc','0-2',302), reply(b'abc','0-2',200), reply(b'abc','1-3'), reply(b'xyz','0-2')]:
            client = MagicMock()
            client.getresponse.return_value = bad
            with self.assertRaises(ValueError):
                readiness.probe(pack, client)
            client.request.assert_called_once()

    def test_grid_includes_small_islands_borders_and_interior(self):
        corners = [(120.1,180.1),(124.8,180.1),(124.8,184.8),(120.1,184.8),(120.1,180.1)]
        cells = regions.occupied([regions.invert(*p) for p in corners])
        self.assertEqual(cells,{(i,j) for i in range(120,125) for j in range(180,185)})
        self.assertEqual(regions.occupied([[-78.91,44.15],[-78.9,44.15],[-78.9,44.16],[-78.91,44.15]]),{(143,185)})

    def test_province_plan(self):
        areas = regions.plan()
        self.assertEqual(len(areas),len({r['id'] for r in areas}))
        self.assertEqual(len({z for r in areas for z in r['zones']}),171)
        scugog = next(a for a in areas if a['id']=='on-9-143-185')
        self.assertIn('FMZ 17',scugog['zones'])
        self.assertIn('WMU 73',scugog['zones'])
        self.assertTrue(all(0<len(r['name'])<=120 for r in areas))
        places = readiness.read(regions.DATA / 'waters.json')
        points = [r['point'] for r in places['waters']] + [
            p for group in places['sanctuaries'].values() for p in group]
        points += [s['point'] for s in readiness.read(regions.DATA/'access.json')['sites']]
        ids = {r['id'] for r in areas}
        for point in filter(None, points):
            x, y = regions.project(*point)
            self.assertIn(f'on-{regions.ZOOM}-{floor(x)}-{floor(y)}', ids)
        self.assertTrue(all(readiness.covered(r['bounds'], [area['bounds'] for area in areas]) for r in areas))

    def test_download_coverage_detects_a_hole_between_regions(self):
        target = [0,0,4,2]
        split = [[0,0,1,2],[1,0,4,1],[1,1,4,2]]
        self.assertTrue(readiness.covered(target, split))
        self.assertFalse(readiness.covered(target, split[:-1]+[[1,1.001,4,2]]))
        self.assertFalse(readiness.covered(target, split[1:]+[[0,0,.999,2]]))
        self.assertFalse(readiness.covered(target, []))

    def test_source_masks_keep_islands_and_terrain_neighbours(self):
        cells = {(141,186),(142,186),(145,186),(145,187)}
        areas = [{'id':f'on-9-{x}-{y}'} for x,y in cells]
        for collar in (0,1):
            geo = regions.source_mask(areas,collar)
            self.assertEqual(geo['type'],'FeatureCollection')
            actual = set()
            for row in geo['features']:
                ring = row['geometry']['coordinates'][0]
                self.assertEqual(ring[0],ring[-1])
                w,n = [round(c) for c in regions.project(*ring[0])]
                e,s = [round(c) for c in regions.project(*ring[2])]
                actual.update((x,y) for x in range(w,e) for y in range(n,s))
            pad = range(-collar,collar+1)
            self.assertEqual(actual,{(x+i,y+j) for i in pad for j in pad for x,y in cells})

    def test_uses_staged_bytes_and_validates_both_schemas(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            spec = fixture(folder)
            for pack in spec['packs']:
                file = folder / (pack['sha256'] + '.pmtiles')
                self.assertEqual(pack['bytes'], file.stat().st_size)
                self.assertEqual(pack['chunks'], [hashlib.sha256(file.read_bytes()).hexdigest()])
                self.assertEqual(pack['sha256'], spec['regions'][0][pack['kind']])
                self.assertEqual(file.read_bytes(), archive(pack['kind']))

    def test_rejects_malformed_archives(self):
        base = archive('base')
        for index in (0, 7, 16, 24, 97, 98, 99, 101):
            wrong = base[:]
            wrong[index] = 255
            with self.assertRaises((ValueError, OSError, EOFError)):
                maps.read_header(io.BytesIO(wrong), len(wrong), 'protomaps')
        with self.assertRaises(ValueError):
            maps.read_header(io.BytesIO(base), len(base)-1, 'protomaps')
        with self.assertRaisesRegex(ValueError, 'Missing map layers'):
            maps.read_header(io.BytesIO(base), len(base), 'contours')

    def test_archive_must_cover_target(self):
        self.assertTrue(maps.covers([-84,40,-79,45], [-82,44,-79,45]))
        self.assertFalse(maps.covers([-84,40,-79,45], [-85,44,-79,45]))
        for box in ([-110,44,-106,45], [-84,40,-79,39], [-80,42,-81,45], [-75,46,0,90]):
            self.assertFalse(maps.valid_box(box))

    def test_capacity_is_not_inferred_from_unmetered_service(self):
        with tempfile.TemporaryDirectory() as d:
            index = fixture(Path(d))
            now = datetime.now(timezone.utc)
            used = sum(p['bytes'] for p in index['packs'])
            evidence = dict(mapsAllowed=True, checkedAt=now.isoformat(), storageBudgetBytes=used+30, reservedBytes=30,
                            fileLimitBytes=used, availableInodes=10, transferBudgetBytes=used*120,
                            fullAreaDownloadsPerMonth=100, retryPercent=20)
            issues, result = readiness.capacity(index, evidence, now)
            self.assertEqual(issues, [])
            self.assertEqual(result['mapBytes'], used)
            self.assertEqual(result['monthlyTransferEstimate'], used*120)
            for key, wrong in {'storageBudgetBytes':used, 'transferBudgetBytes':used*100,
                               'availableInodes':1, 'fileLimitBytes':100, 'mapsAllowed':False,
                               'checkedAt':'2025-01-01T00:00:00Z', 'reservedBytes':-1}.items():
                self.assertTrue(readiness.capacity(index, dict(evidence, **{key: wrong}), now)[0])
            self.assertTrue(readiness.capacity(index, {}, now)[0])

    def test_site_database_and_shared_archives_count_once(self):
        index = {'packs': [{'sha256':'a', 'bytes':100}, {'sha256':'b', 'bytes':25}],
                 'regions': [{'base':'a'}, {'base':'a', 'contours':'b'}]}
        app = dict(utilityBytes=800, largestAsset=600, checkerAndConfigBytes=30, reviewStoreBytes=400,
                   baseInodes=47)
        now = datetime.now(timezone.utc)
        data = dict(mapsAllowed=True, checkedAt=now.isoformat(), storageBudgetBytes=1405, reservedBytes=50,
                    fileLimitBytes=600, availableInodes=49, transferBudgetBytes=111000,
                    fullAreaDownloadsPerMonth=100, retryPercent=20,
                    observed={'inodesUsed': 11, 'inodeLimit': 60})
        issues, metrics = readiness.capacity(index, data, now, app)
        self.assertEqual(issues, [])
        self.assertEqual(metrics['estimatedInodes'], 49)
        self.assertEqual(metrics['largestAreaBytes'], 125)
        self.assertEqual(metrics['firstDownloadBytes'], 925)
        self.assertEqual(metrics['monthlyTransferEstimate'], 111000)
        self.assertEqual(metrics['totalBytesBeforeReserve'], 1355)
        for bad in [{'fileLimitBytes':599}, {'transferBudgetBytes':110999}, {'storageBudgetBytes':1404},
                    {'availableInodes':48}, {'availableInodes':50}, {'domain':'wrong.test'}, {'scope':'site'},
                    {'mapsAllowed':1}, {'checkedAt':None}, {'retryPercent':True}]:
            self.assertTrue(readiness.capacity(index, data | bad, now, app)[0])
        incomplete, estimates = readiness.capacity(index, {}, now, app)
        self.assertTrue(incomplete)
        self.assertIsNone(estimates['monthlyTransferEstimate'])
        self.assertEqual(estimates['totalBytesBeforeReserve'], 1355)
