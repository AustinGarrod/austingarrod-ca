"""Report missing release evidence without storing any cPanel credentials or changing the live site."""
import argparse
from datetime import date, datetime, timezone
from hashlib import sha256
from http.client import HTTPSConnection, HTTPException
import json
from pathlib import Path
import re
import sys
import time
from urllib.parse import urlsplit
import maps
import regions

ROOT = maps.ROOT
DATA = maps.TARGET.parent / 'data'
KINDS = {'wmu', 'park', 'federal', 'reserve', 'preserve', 'municipality', 'upper', 'authority', 'municipal-park'}
HOST = 'https://austingarrod.ca/ontario-map-files/'


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def hashfile(file):
    return sha256(file.read_bytes()).hexdigest()


def footprint(folder, status, built=ROOT/'dist', fishing_status=None):
    """Count the utility payload, its shell assets and the private reviewer separately.

    Use the staged index in place of the preview index. Charging each new
    download for the entire shell, both references and the largest region
    deliberately ignores cross-utility sharing, caching and HTTP compression.
    """
    app = built / 'utilities/ontario-outdoors'
    index = folder / 'maps.json'
    public = app if (app / 'index.html').is_file() else DATA.parent
    files = {p for p in public.rglob('*') if p.is_file()}
    problems = []
    if public != app or not (app / 'utility-release.json').is_file():
        problems.append('Run the full site build to measure the offline shell and guide')
    else:
        if any(not (app/'data'/file).is_file() or hashfile(app/'data'/file) != hashfile(DATA/file)
               for file in ('catalog.json', 'fish/catalog.json')):
            problems.append('Rebuild the site for the new guide edition')
        for url in read(app / 'utility-release.json')['assets']:
            maps.require(re.fullmatch(r'/(?:fonts|_astro)/[\w.-]+', url) and '..' not in url,
                         'Unexpected release asset')
            files.add(built / url[1:])
    if index.is_file():
        files.discard(public / 'maps.json')
        files.add(index)
    sizes = [file.stat().st_size for file in files]
    # Extra launch record, map .htaccess, endpoints and private checker.
    extra = [ROOT / 'public/api/v1' / f for f in ('_outdoors.php', 'outdoors.php', '_outdoors_check.php')]
    extra += [ROOT / 'server/ontario-outdoors' / f for f in ('monitor.php', 'sources.php')]
    extra += [Path(__file__).with_name('maps.htaccess')]
    operational = [p.stat().st_size for p in extra]
    if not (public/'launch.json').is_file():
        operational.append(256)
    monitor = status.get('storageBytes')
    if type(monitor) is not int or monitor <= 0:
        monitor = 0
        problems.append('Measure the private monitor database with sources.php status')
    if fishing_status is not None:
        fishing_bytes = fishing_status.get('storageBytes')
        if type(fishing_bytes) is int and fishing_bytes > 0:
            monitor += fishing_bytes
        else:
            problems.append('Measure the fishing review store with sources.php status --fishing')
    # Files plus directories, including transient lock/journal files.
    directories = sum(p.is_dir() for p in public.rglob('*')) + 1
    return problems, {
        'utilityBytes': sum(sizes), 'utilityFiles': len(sizes), 'largestAsset': max(sizes),
        'checkerAndConfigBytes': sum(operational), 'reviewStoreBytes': monitor,
        'baseInodes': len(sizes) + len(operational) + directories + 7,
    }


def capacity(index, evidence, now, app=None):
    """Use remaining quota or a documented operating budget when no fixed quota is reported."""
    problems = []
    packs = {p['sha256']: p['bytes'] for p in index['packs']}
    full = sum(packs.values())
    app = app or {}
    largest = max([app.get('largestAsset', 0), *packs.values()])
    area = max([0, *(packs[a['base']] + packs.get(a.get('contours'), 0) for a in index['regions'])])
    first_download = app.get('utilityBytes', 0) + area
    footprint_bytes = (full + app.get('utilityBytes', 0) + app.get('checkerAndConfigBytes', 0)
                       + app.get('reviewStoreBytes', 0))
    inodes = len(packs) + app.get('baseInodes', 2)
    transfer = None
    if (type(evidence.get('fullAreaDownloadsPerMonth')) is int and evidence['fullAreaDownloadsPerMonth'] > 0
            and type(evidence.get('retryPercent')) is int and evidence['retryPercent'] >= 0):
        transfer = (first_download * evidence['fullAreaDownloadsPerMonth'] * (100 + evidence['retryPercent']) + 99)//100
    counters = evidence.get('observed') or {}
    limits = counters.get('inodeLimit'), counters.get('inodesUsed')
    if all(type(n) is int for n in limits) and limits[0] > 0:
        observed = max(0, limits[0] - limits[1])
        if type(evidence.get('availableInodes')) is int and evidence['availableInodes'] > observed:
            problems.append('Reported free inodes exceed the observed file limit')
    if evidence.get('domain', 'austingarrod.ca') != 'austingarrod.ca' or evidence.get('scope', 'account') != 'account':
        problems.append('Use the AustinGarrod.ca hosting account for the capacity check')
    for key in ('storageBudgetBytes', 'transferBudgetBytes', 'fileLimitBytes', 'availableInodes',
                'reservedBytes', 'fullAreaDownloadsPerMonth', 'retryPercent'):
        n = evidence.get(key)
        if type(n) is not int or n < (0 if key in ('reservedBytes','retryPercent') else 1):
            problems.append('Supply a verified ' + key)
    if evidence.get('mapsAllowed') is not True:
        problems.append('Confirm HostPapa permits these downloads on this site plan')
    try:
        checked = datetime.fromisoformat(evidence.get('checkedAt','').replace('Z','+00:00'))
        age = (now - checked).total_seconds()
        if age < 0 or age >= 7 * 86400:
            problems.append('Refresh the hosting check within a week of publication')
    except (ValueError, TypeError, AttributeError):
        problems.append('Record the hosting check time including its UTC offset')
    if not problems:
        if largest > evidence['fileLimitBytes']:
            problems.append('A map or site asset exceeds the verified file size limit')
        if footprint_bytes + evidence['reservedBytes'] > evidence['storageBudgetBytes']:
            problems.append('Insufficient free disk after allowing space for normal site operation')
        if inodes > evidence['availableInodes']:
            problems.append('Insufficient free inodes')
        if transfer > evidence['transferBudgetBytes']:
            problems.append('Expected downloads exceed the monthly map transfer budget')
    return problems, {**app, 'mapBytes': full, 'largestAreaBytes': area, 'largestFile': largest,
                      'totalBytesBeforeReserve': footprint_bytes, 'estimatedInodes': inodes,
                      'firstDownloadBytes': first_download, 'monthlyTransferEstimate': transfer}


def probe(pack, connection):
    """Check the first and final pieces of each staged archive on the real origin."""
    path = urlsplit(HOST).path + pack['sha256'] + '.pmtiles'
    for i in sorted({0, len(pack['chunks'])-1}):
        start = i * pack['chunkBytes']
        end = min(pack['bytes'], start + pack['chunkBytes'])-1
        headers = {'Range': f'bytes={start}-{end}', 'Accept-Encoding': 'identity'}
        # A keep-alive connection can expire between ranges. Retry a broken
        # transport, never a redirect, server refusal or mismatched digest.
        for attempt in range(3):
            try:
                connection.request('GET', path, headers=headers)
                with connection.getresponse() as reply:
                    maps.require(reply.status == 206 and
                                 reply.headers.get('Content-Range') == f"bytes {start}-{end}/{pack['bytes']}" and
                                 reply.headers.get('Content-Encoding','identity') == 'identity', 'Invalid range response')
                    content = reply.read(end-start+2)
                    maps.require(len(content) == end-start+1 and sha256(content).hexdigest() == pack['chunks'][i],
                                 'A range did not match the staged map')
                break
            except (OSError, HTTPException):
                connection.close()
                if attempt == 2:
                    raise
                time.sleep(attempt+1)


def covered(target, boxes):
    """Cover every vertical strip, allowing operators to split or combine original cells."""
    west, south, east, north = target
    nearby = [(max(w,west), s, min(e,east), n) for w,s,e,n in boxes
              if w < east and e > west and s < north and n > south]
    cuts = sorted({west, east, *[v for w,_,e,_ in nearby for v in (w,e)]})
    for left, right in zip(cuts, cuts[1:]):
        top = south
        for lo, hi in sorted((s,n) for w,s,e,n in nearby if w <= left and e >= right):
            if lo > top:
                break
            top = max(top, hi)
        if top < north:
            return False
    return True


def archive_checks(folder, index, live):
    ids = {}
    issues = []
    for pack in index['packs']:
        digest = pack['sha256']
        maps.require(re.fullmatch('[0-9a-f]{64}', digest) and digest not in ids, 'Invalid map identifier')
        ids[digest] = pack
        file = folder / 'ontario-map-files' / (digest + '.pmtiles')
        if not file.is_file():
            issues.append('Staged archive missing for ' + digest[:12])
            continue
        body = sha256()
        with file.open('rb') as f:
            size = file.stat().st_size
            contents = maps.read_header(f, size, pack['schema'])
            f.seek(0)
            valid = all(contents[k] == pack[k] for k in contents)
            valid &= pack['chunkBytes'] == maps.CHUNK and size == pack['bytes']
            for piece in pack['chunks']:
                chunk = f.read(maps.CHUNK)
                valid &= bool(chunk) and sha256(chunk).hexdigest() == piece
                body.update(chunk)
            valid &= not f.read(1) and body.hexdigest() == digest
        if not valid:
            issues.append('Corrupt archive or catalogue for ' + digest[:12])
    if not live:
        issues.append('Test HostPapa byte ranges after staging the files using --probe')
    if not index['regions']:
        issues.append('No detailed offline areas have been staged')
    if any(not r.get('contours') for r in index['regions']):
        issues.append('Supply the optional contour layer for each area')
    seen = set()
    for r in index['regions']:
        maps.require(maps.ID.fullmatch(r['id']) and r['id'] not in seen and maps.valid_box(r['bounds']),
                     'Invalid area identifier or extent')
        seen.add(r['id'])
        for kind in ('base', 'contours'):
            if kind == 'contours' and not r.get(kind):
                continue
            ref = ids[r[kind]]
            maps.require(ref['kind'] == kind and maps.covers(ref['bounds'], r['bounds']), 'Mismatched area')
            if 'example.org' in ref['license'] or r['id'] == 'test-fixture':
                issues.append('Test tiles may never be published')
    if seen:
        boxes = [r['bounds'] for r in index['regions']]
        gaps = [r['id'] for r in regions.plan() if not covered(r['bounds'], boxes)]
        if gaps:
            issues.append(f'Missing full download coverage in {len(gaps)} areas including {gaps[0]}')
    if live and not issues:
        connection = HTTPSConnection(urlsplit(HOST).hostname, timeout=90)
        try:
            for index_number, pack in enumerate(index['packs'], 1):
                try:
                    probe(pack, connection)
                except (OSError, HTTPException, ValueError) as error:
                    issues.append('HostPapa range verification failed for ' + pack['sha256'][:12] + ' · ' + str(error))
                    break
                if index_number % 50 == 0:
                    print('Verified ranges for', index_number, 'archives', file=sys.stderr, flush=True)
        finally:
            connection.close()
    return issues


def guide_checks(evidence, status, now, activity='hunting'):
    issues = []
    fish = activity == 'fishing'
    folder = DATA / ('fish' if fish else 'hunt')
    kinds = KINDS - {'wmu'} | {'fmz'} if fish else KINDS
    edition = read((folder if fish else DATA) / 'catalog.json')['edition']
    sources = read(folder / 'sources.json')
    authorities = read(folder / 'authorities.json')
    municipalities = [a for a in authorities if a['kind'] in ('municipality','upper')]
    missing = [a for a in authorities if not a['research'].get('date') or not a.get('contact') or
               not (a.get('phone') or a['contact'].startswith('https://'))]
    if missing or len(municipalities) != 444:
        issues.append('Incomplete local research or contact directory')
    # An acknowledged gap stays visibly incomplete. A contact URL is never treated as a verified bylaw.
    if evidence.get('jurisdictionsReviewedForEdition') != edition:
        issues.append('Review the jurisdiction register, including contact-only entries, for this edition')
    if status.get('edition') != edition or status.get('total') != len(sources) or not (
            0 <= now.timestamp() - status.get('at', 0) < 86400):
        issues.append('Check all enrolled sources and collect a current monitor status for this edition')
    elif status.get('unready') != 0 or status.get('attemptedToday') != len(sources) or not status.get('required'):
        issues.append('Run the daily check and review all sources behind published rules in the utility admin')
    guide = read(folder / (activity + '.json'))
    if not guide['from'] <= now.date().isoformat() <= guide['through']:
        issues.append('Refresh the ' + activity + ' guide')
    if not fish and not guide['federalFrom'] <= now.date().isoformat() <= guide['federalThrough']:
        issues.append('Refresh the migratory game bird summary')
    atlas = read(folder / 'atlas.json')
    layers = {l['kind']: l for l in atlas['layers']}
    if kinds - set(layers):
        issues.append('Missing map layers · ' + ', '.join(sorted(kinds-set(layers))))
    for key, layer in layers.items():
        if layer.get('planning') and key in kinds:
            issues.append('Replace the planning map with official ' + key + ' boundaries')
        if key in ('wmu','fmz') and layer['codes'] != (20 if fish else 151):
            issues.append('Incomplete ' + key + ' geography')
        if layer['unmatched'] and evidence.get('unmatchedReviewedForEdition') != edition:
            issues.append('Review unmatched ' + key + ' features against the directory')
    return issues, {'jurisdictions': len(authorities), 'municipalities': len(municipalities),
                    'partialOrMissing': sum(not a['complete'] for a in authorities),
                    'sources': len(sources), 'edition': edition}


def run():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--uploads', type=Path, default=ROOT/'output/ontario-outdoors/uploads')
    cli.add_argument('--evidence', type=Path, help='Private checked allowances and review record')
    cli.add_argument('--status', type=Path, help='JSON from sources.php status')
    cli.add_argument('--fishing-status', type=Path, help='JSON from sources.php status public --fishing')
    cli.add_argument('--probe', action='store_true', help='Read verified sample ranges from the production host')
    cli.add_argument('--publish-index', action='store_true', help='Copy the tested index locally when every check passes')
    cli.add_argument('--capacity-only', action='store_true', help='Before uploading any tiles')
    args = cli.parse_args()
    if args.capacity_only and (args.probe or args.publish_index):
        cli.error('Capacity-only mode cannot publish or probe')
    now = datetime.now(timezone.utc)
    evidence = read(args.evidence) if args.evidence else {}
    status = read(args.status) if args.status else {}
    fishing = read(args.fishing_status) if args.fishing_status else {}
    staged = args.uploads / 'maps.json'
    index = read(staged) if staged.exists() else {'packs': [], 'regions': [], 'schema': 1}
    maps.require(index['schema'] == 1, 'Wrong map catalogue version')
    issues, site = footprint(args.uploads, status, fishing_status=fishing)
    budget_issues, metrics = capacity(index, evidence, now, site)
    issues.extend(budget_issues)
    if type(evidence.get('availableInodes')) is int:
        metrics['remainingInodes'] = evidence['availableInodes'] - metrics['estimatedInodes']
    if args.capacity_only:
        if not index['packs']:
            issues.append('Stage maps to calculate total size')
    else:
        checks, usage = guide_checks(evidence, status, now)
        issues.extend(checks)
        metrics.update(usage)
        checks, usage = guide_checks(evidence.get('fishing', {}), fishing, now, 'fishing')
        issues.extend('Fishing · ' + issue for issue in checks)
        metrics['fishing'] = usage
        issues.extend(archive_checks(args.uploads, index, args.probe and not issues))
        if evidence.get('coverageReviewedForMaps') != (hashfile(staged) if staged.exists() else ''):
            issues.append('Check province-wide map availability, layers, dates and attribution against the staged index')
    print(json.dumps({'ready': not issues, 'metrics': metrics, 'blockers': issues}, indent=2, ensure_ascii=False))
    if issues:
        return 1
    if args.publish_index:
        temp = maps.TARGET.with_suffix('.next')
        temp.write_bytes(staged.read_bytes())
        temp.replace(maps.TARGET)
        record = {'edition': metrics['edition'], 'fishingEdition': metrics['fishing']['edition'],
                  'maps': hashfile(maps.TARGET), 'checked': now.date().isoformat()}
        (maps.TARGET.parent / 'launch.json').write_bytes((json.dumps(record) + '\n').encode())
        print('Updated the local files only. Rebuild and review the site before deployment.')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(run())
    except (OSError, TypeError, KeyError, ValueError) as exc:
        sys.exit('Readiness could not be established · ' + str(exc))
