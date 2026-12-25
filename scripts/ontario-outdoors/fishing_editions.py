"""Publish angling records. The November 2026 workbook is an input, never a 2027 authority.

The Ministry's editions were compared on 2026-12-25. The 2027 changes below use the
FMZ chapters (including every brook trout list in 15), notices and sanctuary dates.
Regenerate the 2026 input with import_fishing.py. Recheck the comparisons before
changing a pin. Never roll the rules past the last published year.
"""
from collections import defaultdict
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
import argparse
import json
import math
import re
import unicodedata

from fishing_2026 import WORKBOOK
from fishing_sections import SECTIONS
from import_fishing import DEFAULT_DATA, write
from seasons import season

HERE = Path(__file__).resolve().parent
GUIDES = {
    '2026': '5ea2849eea0d8231055445e3a88928500daa3d5195c81bfcfba43c32bebca920',
    '2027': 'cbe6ed8503cd6723803f51f0d7731ba3dfa176d3313ad8cda3722375d98b8116',
}
BAIT = 'Live fish may not be used or held as bait for any species.'
ICE = 'Only one line may be used when angling through the ice.'
WINTER = 'Second Sunday in February to September 15'
SPRING = 'Fourth Saturday in April to September 30'
MARCH = 'No fishing from March 1 to Friday before the third Saturday in May'
ALL = 'All species'
BASS = 'Largemouth and Smallmouth Bass or any combination'
WALLEYE = 'Walleye and Sauger or any combination'
BROOK = 'Brook Trout'
AURORA = {
    's107035684': '17-5140-53675',  # Big Club
    's107035744': '17-4717-52929',  # Nayowin
    's107035752': '17-5258-53467',  # Pallet, Nordica (not Duff)
}
COMM = '17-4986-54342'
SCUGOG = '17-6715-48930'


def calendar(rule, year):
    mode, spans = season(rule['season'], year)
    if mode == 'unknown' or (mode == 'inherit' and not rule.get('link')):
        raise ValueError(rule)
    return dict(rule, year=year, mode=mode, windows=spans)


def exception(key, zone, link, area, species, dates, limits=(), notes=(), kind='water'):
    return dict(id='guide-2027-' + key, zone=str(zone), kind=kind, species=species, season=dates,
                area=area, link=link, limits=list(limits), requirements=list(notes), source=f'fmz-{zone}')


def attach(water, link, whole=False):
    for field in (['links', 'whole'] if whole else ['links']):
        if link not in water.setdefault(field, []):
            water[field].append(link)


def name_key(name):
    name = unicodedata.normalize('NFKD', name.lower().split(' (')[0])
    return re.sub('[^a-z0-9]', '', name)


def link_whole_waters(waters, rules, sites):
    """Use enumerated links plus unqualified lake names. Never match a reach by distance.

    A sanctuary point can disambiguate two lakes of the same name. Requiring
    a township-only suffix keeps causeways, bays and tributaries separate.
    """
    names = defaultdict(list)
    by_link = defaultdict(list)
    for w in waters.values():
        names[name_key(w['name'])].append(w)
        for link in w['links']:
            by_link[link].append(w)
    for r in rules:
        if not r.get('link'):
            continue
        link = r['link']
        label = r['area'].strip(' .')
        main, _, tail = re.split(r'\s+([-–—])\s+', label, maxsplit=1) if re.search(
            r'\s+[-–—]\s+', label) else (label, '', '')
        if not re.search(r'\b(Lake|Pond|Lac)\b', main, re.I):
            continue
        if tail and not re.fullmatch(r"[A-Za-zÀ-ž .,'’&-]+ (?:Twp|Township)s?", tail, re.I):
            continue
        if '(' in main and not re.search(r'\(\d+°', main):
            continue
        key = name_key(main)
        if r['kind'] == 'sanctuary':
            options = [w for w in names[key] if w['point'] and any(
                math.hypot((w['point'][0]-x)*75, (w['point'][1]-y)*111) < 3 for x, y in sites.get(link, []))]
        else:
            options = [w for w in by_link[link] if name_key(w['name']) == key]
        if len(options) == 1:
            attach(options[0], link, True)

    # Areas whose descriptions explicitly include the entire named lake.
    for key, link in [(SCUGOG, 'w125209619'), ('17-5770-51258', 'w125209295'),
                      ('17-6327-49193', 'w125209568'), ('17-6286-49481', 'w125209568'),
                      (COMM, 's107035692'), ('17-7092-51120', 'w125209523'),
                      ('17-6403-50645', 'w125209447'), *((w, link) for link, w in AURORA.items())]:
        attach(waters[key], link, True)
    # These exception boundaries name the entire lake as well as other waters.
    # A separate bay, access site, sanctuary or tributary is never included here.
    full = {
        '15-3980-56120': ['w125208723'], '15-3949-56006': ['w125208723'],
        '15-5320-54970': ['w125208784', 'w322135853'],
        '15-5203-55093': ['w125208844', 'w322135988'],
        '15-3726-54565': ['w125208796', 'w322135938'],
        '16-3921-55210': ['w125208870'], '17-6712-49387': ['w125209606'],
    }
    for water, links in full.items():
        for link in links:
            if link not in waters[water]['links']:
                raise ValueError('Recheck named-water association: ' + water)
            attach(waters[water], link, True)
    for r in rules:
        if r['species'] == 'Aurora Trout':
            only, = by_link[r['link']]
            attach(only, r['link'], True)
    # The park group includes rivers that cross its boundary. Offer the
    # sanctuary as a selectable section, never as a whole-water closure.
    for water in by_link['w125209389']:
        attach(water, 's107036007')
    attach(waters['17-6966-50501'], 's107036007', True)
    attach(waters['17-6966-50501'], 'w125209517', True)
    attach(waters[SCUGOG], 's107035357')
    attach(waters['15-6990-54234'], 's107035594')
    for link in ('s107035676', 's107035677', 's107035678', 's27-babitabonanik', 's27-obawanga'):
        attach(waters['16-6003-54025'], link)


def brook_trout(waters):
    # 2027 summary pp. 107-111, FMZ 15. [name, longitude, latitude,
    # matched 2026 Waterbody Location Identifier or ""].
    groups = json.loads((HERE / 'fmz15-brook-2027.json').read_text('utf8'))
    if {k: len(v) for k, v in groups.items()} != {
            'allYear': 179, 'allYearNoBaitfish': 17, 'spring': 49, 'springNoBaitfish': 33}:
        raise ValueError('Reconcile the complete FMZ 15 tables')
    seen = set()
    for group, entries in groups.items():
        spring = group.startswith('spring')
        for name, lon, lat, key in entries:
            if not key:
                # 00 is an application namespace, outside Ontario's UTM zones.
                # Derived from the published position, stable across reordering.
                digits = str(int(sha256(f'{lon},{lat}'.encode()).hexdigest()[:12], 16) % 10**9).zfill(9)
                key = f'00-{digits[:4]}-{digits[4:]}'
                if key in waters:
                    raise ValueError('Duplicate location ' + key)
                waters[key] = dict(id=key, name=name, point=[lon, lat], aliases=[], links=[])
            w = waters[key]
            if key in seen or math.hypot((w['point'][0]-lon)*75, (w['point'][1]-lat)*111) > 1.7:
                raise ValueError('Check FMZ 15 match ' + name)
            seen.add(key)
            if name not in [w['name'], *w['aliases']]:
                w['aliases'].append(name)
            link = 'b' + key
            attach(w, link, True)
            area = f'{name} ({lat:.6f}°N, {-lon:.6f}°W)'
            yield exception(link, 15, link, area, BROOK, SPRING if spring else 'Open all year',
                            ['S - 2', 'C - 1'] if spring else ['S - 5', 'C - 2'],
                            [BAIT] if group.endswith('NoBaitfish') else [],
                            'water' if spring else 'opportunity')


def annual_changes(baseline, waters, sites):
    """Apply the 2027 guide's changes to the reviewed common season expressions."""
    for old in baseline:
        r = dict(old, id=old['id'].replace('-2026-', '-2027-'))
        link = r.get('link')
        zone = r['zone']
        if r['species'] == 'Aurora Trout':
            continue
        if link in ('s107035676', 's107035677', 's107035678', 's107035692', 'w125209461'):
            continue
        if zone == '15' and r['species'] == BROOK and r['kind'] in ('opportunity', 'water'):
            if r['mode'] != 'inherit' or link == 'w125209523':
                # These three leave the species table but remain in the bait list.
                if link in ('w125208334', 'w125209404', 'w125209430'):
                    yield exception('bait-' + link, 15, link, r['area'], ALL,
                                    'Refer to zone-wide seasons and limits', notes=[BAIT])
                continue
        if link == 's107035594':
            r.update(area='Savanne River from Savanne Lake (48°49′55″N, 90°05′56″W) downstream to '
                     'Lac des Mille Lacs (48°51′46″N, 90°21′21″W)', source='fmz-6')
        if link in AURORA:
            r.update(season='No fishing from January 1 to July 31 and October 16 to December 31',
                     requirements=[BAIT], source='fmz-8')
            yield exception('aurora-' + link, 8, link, r['area'], 'Aurora Trout', 'August 1 to October 15',
                            ['S - 1', 'C - 0'], [BAIT, 'Include in the combined trout and salmon limit.'],
                            'opportunity')
        if link in ('s107035793', 's107035831', 's319532814'):
            r.update(season='Closed all year', requirements=[], source='fmz-10')
            if link == 's107035793':
                # The revised guide identifies the OTHER Carol Lake. Retain a
                # hold on the former location instead of moving a point silently.
                r.update(review='The 2027 rotation closes Carol Lake but the guide gives a different '
                         'longitude than in 2026. Confirm which Carol Lake with the ministry.')
        if zone == '15' and r['kind'] == 'sanctuary':
            row = r['rows'][0]
            if row in (466, 484, 485, 488, 502, 505, 509, 516, 530, 535, 537, 540, 541):
                r.update(season=MARCH)
            if row in (518, 526):
                r.update(season='No fishing from March 1 to June 15')
        if link == 'w125209523':
            r.update(area='Windigo Lake — Clara Township', requirements=[ICE, 'None between 40 and 55 cm.'])
        yield r

    for key, point, area in [
            ('babitabonanik', [-85.624, 48.694],
             'White Lake, Babitabonanik Bay south of 48°41′43″N from 85°37′33″W to 85°37′18″W, '
             'including White River up to Mobert Road (48°41′36″N, 85°36′41″W).'),
            ('obawanga', [-85.617222, 48.788333],
             'White Lake, Obawanga Narrows and Shabotik Bay northeast of the line from 48°49′54″N, '
             '85°36′30″W to 48°49′12″N, 85°35′52″W. Includes Shabotik River to the head of the rapids '
             '(48°51′42″N, 85°31′14″W), Kwinkwaga River to the island (48°50′47″N, 85°29′36″W), '
             'Atikameg Lake, Pickle Creek to the pond (48°52′07″N, 85°35′59″W) and McGill Creek to '
             '48°52′21″N, 85°34′59″W.')]:
        link = 's27-' + key
        sites[link] = [point]
        yield exception(key, 7, link, area, ALL, 'No fishing from March 15 to June 30', kind='sanctuary')

    for name in ['Brown Trout', BROOK, 'Rainbow Trout']:
        brown = name == 'Brown Trout'
        yield exception('commando-' + name.split()[0].lower(), 8, 'w125209026',
                        'Commando Lake — Glackmeyer Township', name, 'Open all year' if brown else WINTER,
                        ['S - 5', 'C - 2'] if brown else [])
    attach(waters['17-4713-52384'], 's27-carol', True)
    yield exception('carol', 10, 's27-carol', 'Carol Lake (47°18′01″N, 81°22′45″W)', ALL,
                    'Closed all year', kind='sanctuary')
    yield from brook_trout(waters)
    yield exception('north', 15, 'w125209447', 'North Lake — Proudfoot Township', BROOK, SPRING,
                    ['S - 2', 'C - 1'])
    yield exception('windigo', 15, 'w125209523', 'Windigo Lake — Clara Township', BROOK, SPRING,
                    ['S - 2', 'C - 1'], [ICE])
    area = ('Pickerel River from Dollars Lake north and south dams to the FMZ 10 boundary '
            '(46°00′06″N, 80°43′42″W), including Cantin and Trestle Gully lakes and Deep, Muskrat and David’s bays.')
    common = 'January 1 to third Sunday in March and third Saturday in May to December 31'
    for key, fish, dates, limits in [
            ('bass', BASS, common, ['S - 4, any size', 'C - 2, any size']),
            ('muskie', 'Muskellunge', 'Third Saturday in June to December 15', ['S - 1, over 137 cm', 'C - 0']),
            ('pike', 'Northern Pike', common, ['S - 4, only 1 over 61 cm and none over 86 cm',
                                                'C - 2, none over 61 cm']),
            ('walleye', WALLEYE, common, [q + ', none between 43 and 60 cm and only 1 over 60 cm'
                                        for q in ['S - 4', 'C - 2']])]:
        yield exception('pickerel-' + key, 15, 'w125209461', area, fish, dates, limits)


def reconcile_northwest(r):
    """Both annual guides, FMZs 2, 4 and 5, and the zone variation orders.

    Some workbook fields combine season and size periods or omit the second
    Conservation column. Keep distinct daily and possession caps where needed.
    """
    link = r.get('link')
    if link == 'w125208715':
        r['requirements'] = ['Only one barbless hook may be used',
            'Non-Canadian residents need a free special tag from a Lake St. Joseph tourist operator.']
    if link == 'w125208723' and r['species'] == BASS:
        # Sydney Lake pilot area. The summer size exemption is not a closure.
        r.update(season='Refer to zone-wide seasons and limits',
                 limits=[f'{code} - 1, must be less than 35 cm from Jan. 1 - June 30 & Dec. 1 - Dec. 31'
                         for code in ('S', 'C')])
    if r['zone'] != '5':
        return
    if link == 'w125208838':
        if r['species'] == BASS:
            # Shoal Lake above Ash Rapids. S-0 / C-0 until July 1.
            r['season'] = 'Refer to zone-wide seasons and limits'
        if r['species'] == 'Walleye':
            r['species'] = WALLEYE
    if link == 'w125208844' and r['species'] == WALLEYE:
        # Wabigoon's S-2 is the visitor daily cap, in the visitor table.
        r['limits'] = [v for v in r['limits'] if not v.startswith('S-2')]
    if link in ('w125208785', 'w125208787', 'w125208799') and r['species'] == 'Lake Trout':
        r['limits'] = ['S-1, any size (Daily Catch and Retain Limit)',
                       'S-2, not more than 1 greater than 65 cm (Possession Limit)',
                       'C-1, any size (Daily Catch and Retain and Possession Limit)']
    if r['kind'] != 'visitor':
        return
    if link == 'w125429627':
        r['area'] = 'Other waters of FMZ 5 without a specific walleye or sauger exception'
    for i, line in enumerate(list(r['limits'])):
        if not line.startswith('C') or '(Daily Catch and Retain Limit)' not in line:
            continue
        if link in ('w322122313', 'w322135950', 'w322135959'):
            # Rainy Lake, upper Rainy and Seine River systems.
            r['limits'].append(line.replace('C-1', 'C-2').replace('Daily Catch and Retain', 'Possession'))
        else:
            r['limits'][i] = line.replace('Daily Catch and Retain', 'Daily Catch and Retain and Possession')


def compile_editions(snapshot, places):
    if snapshot['sha256'] != WORKBOOK or places['edition'] != WORKBOOK:
        raise ValueError('Review the input edition first')
    locations = deepcopy(places)
    waters = {w['id']: w for w in locations['waters']}
    sites = locations['sanctuaries']
    baseline = [dict(r) for r in snapshot['rules'] if r['kind'] != 'other']
    # The two North Kenora pilot-area summaries in the water sheet duplicate
    # the non-Canadian table. Both FMZ 2 and FMZ 4 limit those entries to visitors.
    baseline = [r for r in baseline if r.get('link') not in ('w125208723', 'w125208768')
                or r['kind'] == 'visitor']
    # Several OGF IDs join a closed lake to the wider park, or two reaches
    # with different dates. Separate the legal descriptions before indexing.
    park = [r for r in baseline if r.get('area') == 'Algonquin Park.']
    if len(park) != 8 or len({r['season'] for r in park}) != 1:
        raise ValueError('Review the Algonquin Park sanctuary rows')
    baseline = [r for r in baseline if r not in park or r['link'] == 's107036007']
    for r in baseline:
        reconcile_northwest(r)
        if r.get('link') in SECTIONS:
            r['area'] = SECTIONS[r['link']]
        if r.get('link') == 'w125208798':
            r['requirements'] = [s if not s.startswith('A Lake Trout tag') else
                'Only anglers with a valid lake trout tag and fishing licence may keep lake trout here.'
                for s in r['requirements']]
        if r.get('link') == 's107036007':
            r.update(rows=sorted(n for record in park for n in record['rows']),
                     requirements=[BAIT, 'No dip nets or baitfish traps for collecting baitfish in Algonquin Park.'])
        if r.get('link') == 's107035326' and 'Osprey' in r['area']:
            # A shared point cannot identify the applicable township.
            r['link'] = 's107035326-osprey'
            sites[r['link']] = []
            sites['s107035326'] = []
        # The spreadsheet cuts this exclusion list off at "West Lake,".
        if r.get('link') == 'w125209646':
            r['area'] = ('Lake Ontario including the Niagara River below the Falls. Excludes Hamilton and '
                         'Toronto harbours, Frenchman’s, Presqu’ile and Weller’s bays, Murray Canal, East and '
                         'West lakes, the Bay of Quinte west of Glenora Ferry, the St. Lawrence east of the '
                         'line joining Bishops Point and the eastern tips of Howe and Wolfe islands (including '
                         'Lake St. Francis), and other Lake Ontario tributaries.')
    # FMZ 8, Waterbody exceptions in both printed editions. The older extract
    # provides the sanctuary but misses the Commando Lake lake trout season.
    commando = exception('commando-lake', 8, 'w125209026', 'Commando Lake — Glackmeyer Township',
                         'Lake Trout', WINTER)
    baseline.append(dict(commando, id='guide-2026-commando-lake'))
    attach(waters[COMM], 'w125209026', True)
    link_whole_waters(waters, baseline, sites)
    annual = [calendar(r, 2026) for r in baseline]
    annual.extend(calendar(r, 2027) for r in annual_changes(baseline, waters, sites))
    if len(set(r['id'] for r in annual)) != len(annual):
        raise ValueError('Non-unique rule')
    # The rule text from the guide specifies non-Canadian campers.
    notes = {str(z): ['Non-Canadian residents camping on Crown land follow Conservation licence limits.']
             for z in (2, 4, 5, 6)}
    notes['1'] = snapshot['notes']['1']
    notes['2'].extend(['No rainbow smelt as bait, except in Lake Nipigon tributaries.',
                       'No live fish as bait north of 51°48′11″N and west of 89°00′W.'])
    notes['5'] = ['Non-Canadian residents camping on Crown land in the shaded portion of the FMZ 5 map '
                  'must use Conservation limits. While angling from a boat, non-Canadian residents may keep '
                  'no more than the daily limit for each species aboard.']
    notes['19'] = ['Warmouth is protected. Do not catch or possess it.']
    notes['20'] = ['American eel is protected. Do not catch or possess it.']
    for z in ('4', '5', '6'):
        notes[z].append('Do not possess or use rainbow smelt as bait.')
    locations['waters'] = sorted(waters.values(), key=lambda w: (w['name'].casefold(), w['id']))
    edition = {key: snapshot[key] for key in ['schema', 'from', 'sha256', 'source', 'credit', 'sheets']}
    edition.update(through='2027-12-31', guides=GUIDES, notes=notes, rules=annual)
    return edition, locations


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data', type=Path, default=DEFAULT_DATA)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    fish, locations = compile_editions(*(json.loads((args.data / name).read_text('utf8'))
                                        for name in ('fishing.json', 'waters.json')))
    for name, data in [('fishing', fish), ('waters', locations)]:
        path = args.data / 'fish' / (name + '.json')
        if args.check:
            if data != json.loads(path.read_text('utf8')):
                raise ValueError('Rebuild ' + str(path))
        else:
            write(path, data)
    print(len(fish['rules']), 'angling records and', len(locations['waters']), 'named waters')
