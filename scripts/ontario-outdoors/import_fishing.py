"""Compile the Ontario Open Data recreational fishing workbook into a reproducible edition.

Usage: python scripts/ontario-outdoors/import_fishing.py path/to/fishingregs.xls --year 2026
The extension supplied by Ontario can be .xls even though the payload is Open XML.
"""
from collections import Counter
from datetime import date, datetime
from hashlib import sha256
from pathlib import Path
import argparse
import json
import re

from seasons import season
from workbook import tables
from fishing_2026 import reconcile

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATA = ROOT / 'public/utilities/ontario-outdoors/data'
CREDIT = 'Contains information licensed under the Open Government Licence – Ontario.'
URL = 'https://data.ontario.ca/en/dataset/recreational-fishing-regulations-data'
# Source column names are deliberately validated before interpreting any cells.
FIELDS = {
    'Zone Wide Regulations': 'A:Zone Number|B:General Catch and Possession Restriction|D:Bait Restriction|F:Gear Restriction|H:Effective Date|I:Expiry Date',
    'Zone Wide Seasons and Limits': 'A:Zone Number|B:Species|D:Aggregate Trout and Salmon Limit|E:Season|G:Limit Description|I:Limit Type|K:Effective Date|L:Expiry Date',
    'Fish Sanctuaries': 'A:Fish Sanctuary OGF ID|B:Zone Number|C:Waterbody Description|E:Fish Sanctuary|G:Effective Date|H:Expiry Date',
    'Additional Fishing Opportunity': 'A:Waterbody OGF ID|B:Zone Number|C:Species|E:Season|G:Limit|I:Size Limit Only|K:Waterbody Description|M:Effective Date|N:Expiry Date',
    'Non-Angling Methods': 'A:Species|C:Season|E:Non Angling Method Gear|G:Zone Number|H:Zone Note|J:Non Angling Method Limit|L:Effective Date|M:Expiry Date',
    'Non-Canadian Regulations': 'A:Waterbody OGF ID|B:Zone Number|C:Waterbody Description|E:General Catch and Possession Restriction|G:Species Description|I:Season|K:Limit|M:Limit Type|O:Effective Date|P:Expiry Date',
    'Waterbody Exceptions': 'A:Waterbody OGF ID|B:Zone Number|C:Waterbody Description|E:Species|G:Season|I:Size Limit Only|K:Limit|M:Bait Restriction|O:Gear Restriction|Q:Impounding Device Restriction|S:Time of Day Restriction|U:Special Licence Tag|W:General Catch and Possession Restriction|Y:Effective Date|Z:Expiry Date',
    'Waterbody Location': 'A:Waterbody OGF ID|B:Waterbody Location Identifier|C:Official Name|D:Official French Name|E:Unofficial Name|F:Latitude|G:Longitude|H:Effective Date|I:Expiry Date',
    'Fish Sanctuary Location': 'A:Fish Sanctuary OGF ID|B:Latitude|C:Longitude|D:Effective Date|E:Expiry Date',
}


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(obj, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
    path.write_text(payload + '\n', encoding='utf8', newline='\n')


def iso(value):
    return value.date().isoformat() if isinstance(value, datetime) else date.fromisoformat(value).isoformat()


def point(lon, lat):
    if lon is None and lat is None:
        return None
    if not (-96.5 <= lon <= -73 and 41 <= lat <= 57.5):
        raise ValueError(f'Unexpected location {lon}, {lat}')
    return [round(lon, 6), round(lat, 6)]


def compact(*values):
    return list(dict.fromkeys(v.strip() for v in values if v and v.strip()))


def compile_workbook(path, year):
    book = dict(tables(path))
    if set(book) != set(FIELDS):
        raise ValueError(f'Changed workbook schema {set(book) ^ set(FIELDS)}')
    rules, notes, waters, sites, issues = {}, {}, {}, {}, Counter()
    starts, ends = f'{year}-01-01', f'{year}-12-31'
    for i, (name, spec) in enumerate(FIELDS.items()):
        (head, titles), *rows = book[name]
        expected = dict(field.split(':', 1) for field in spec.split('|'))
        if head != 1 or any(titles.get(k) != v for k, v in expected.items()) or not rows:
            raise ValueError(f'Changed columns in {name}')
        start, end = list(expected)[-2:]
        for row, v in rows:
            if iso(v[start]) != starts or iso(v[end]) != ends:
                raise ValueError(f'{name} row {row} outside expected annual edition')
            for col in expected:
                if v.get(col) is None and i != 7:
                    raise ValueError(f'{name} missing {col}{row}')
                if isinstance(v.get(col), str):
                    v[col] = ' '.join(v[col].split())
            if i == 7:
                # A regulatory area can include thousands of places. A place can have many areas.
                pos = point(v['G'], v['F'])
                names = compact(v['C'], v['E'], v['D'])
                if not pos or not names:
                    issues['locationWithoutNameOrPoint'] += 1
                key = str(v['B'])
                if not re.fullmatch(r'[A-Za-z0-9.-]{1,60}', key):
                    raise ValueError(f'Unexpected identifier {key}')
                item = waters.setdefault(key, {'id': key, 'name': names[0] if names else key,
                                               'links': [], 'point': pos, 'aliases': []})
                if item['point'] != pos:
                    issues['sharedIdentifierMultiplePositions'] += 1
                    item['point'] = None
                item['aliases'] = [n for n in compact(*item['aliases'], *names) if n != item['name']]
                item['links'] = compact(*item['links'], 'w' + str(v['A']))
                continue
            if i == 8:
                sites.setdefault('s' + str(v['A']), []).append(point(v['C'], v['B']))
                continue
            zone = str(v[['A', 'A', 'B', 'B', 'G', 'B', 'B'][i]])
            if zone not in {str(z) for z in range(1, 21)}:
                raise ValueError(f'Invalid zone {zone}')
            if i == 0:
                notes[zone] = compact(v['B'], v['D'], v['F'])
                continue
            kind = ['', 'zone', 'sanctuary', 'opportunity', 'other', 'visitor', 'water'][i]
            raw = v[['', 'E', 'E', 'E', 'C', 'I', 'G'][i]]
            mode, windows = season(raw, year)
            if i == 2 and mode not in ('closed', 'restricted'):
                mode, windows = 'unknown', []
            if mode == 'unknown':
                issues['unparsed ' + raw] += 1
            species = {1: 'B', 3: 'C', 4: 'A', 5: 'G', 6: 'E'}.get(i)
            species = (v[species] if species else '') or 'All species'
            if species == 'All Species':
                species = 'All species'
            limit = v.get({1: 'G', 3: 'G', 4: 'J', 5: 'K', 6: 'K'}.get(i, ''))
            if limit and 'refer to zone-wide' in limit.lower():
                limit = ''
            basis = v.get({1: 'I', 5: 'M'}.get(i, ''), '')
            if limit and basis and 'catch and possession' not in basis.lower():
                limit += ' (' + re.split(r'(?:License |Licence - )', basis)[-1] + ')'
            extra = []
            if i == 1:
                # The 2026 extract sets the trout flag for FMZ 20 bass and omits FMZ 19
                # Atlantic salmon. Cross-check the species against the annual aggregate
                # rules in the general guide and the FMZ 20 table, retaining a quality count.
                trout = species.endswith((' Trout', ' Salmon')) or species == 'Splake'
                if (v['D'] == 'Yes') != trout:
                    issues['aggregateFlagMismatch'] += 1
                if trout:
                    extra = ['Trout and salmon, including splake, have a combined limit of 5 with a Sport licence or 2 with a Conservation licence. Lower limits still apply.']
                if zone == '20' and species in ('Largemouth Bass', 'Smallmouth Bass'):
                    extra = ['Both bass species combined: 6 Sport or 2 Conservation. A zero limit overrides this cap.']
            if i == 4:
                # Keep non-angling limits separate from recreational angling.
                extra = compact(v['H'], v['E'] if v['E'].startswith('Dip net') else
                                'Separate method restrictions apply. Consult the official guide.')
            if i == 5:
                extra = compact(v['E'])
            if i == 6:
                extra = compact(*(v[k] for k in 'MOQSUW'))
            if i in (3, 6) and v['I'] and v['I'].lower() != 'no size limits':
                extra = compact(*extra, v['I'])
            area = v['K'] if i == 3 else v['C'] if i in (2, 5, 6) else ''
            link = ('s' if i == 2 else 'w') + str(v['A']) if area else ''
            key = (zone, kind, species, raw, link, area, tuple(extra))
            rule = rules.setdefault(key, {
                'id': f'fish-{year}-{i}-{row}', 'zone': zone, 'kind': kind, 'species': species,
                'season': raw, 'mode': mode, 'windows': windows,
                'limits': [], 'requirements': extra, 'source': f'fmz-{zone}', 'rows': [],
                **({'area': area, 'link': link} if area else {})
            })
            rule['limits'] = compact(*rule['limits'], limit)
            rule['rows'].append(row)
    if {r['zone'] for r in rules.values() if r['kind'] == 'zone'} != {str(z) for z in range(1, 21)}:
        raise ValueError('Missing zone-wide regulations')
    waters = sorted(waters.values(), key=lambda w: (w['name'].casefold(), w['id']))
    linked = set(sites) | {key for w in waters for key in w['links']}
    missing = sorted({r['link'] for r in rules.values() if r.get('link') and r['link'] not in linked})
    exceptions = {r['link'] for r in rules.values() if r.get('link')}
    issues['placesWithoutLinkedRule'] = sum(exceptions.isdisjoint(w['links']) for w in waters)
    edition = {'schema': 1, 'from': starts, 'through': ends, 'source': URL, 'credit': CREDIT,
               'sha256': sha256(path.read_bytes()).hexdigest(), 'sheets': {k: len(v)-1 for k, v in book.items()},
               'quality': {'noLocation': missing, **issues}, 'notes': notes, 'rules': list(rules.values())}
    locations = {'schema': 1, 'edition': edition['sha256'], 'waters': waters, 'sanctuaries': sites}
    if year == 2026:
        reconcile(edition, locations)
    return edition, locations


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('book', type=Path)
    parser.add_argument('--year', type=int, required=True)
    parser.add_argument('--out', type=Path, default=DEFAULT_DATA)
    args = parser.parse_args()
    edition, locations = compile_workbook(args.book, args.year)
    write(args.out / 'fishing.json', edition)
    write(args.out / 'waters.json', locations)
    print(len(edition['rules']), 'rules and', len(locations['waters']), 'places')
    print(edition['quality'])
