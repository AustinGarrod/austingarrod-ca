"""Reconciliation of the supplied extract with provincial guides and orders.

Only use for the inspected file. The annual workbook omits some closed species
and the 2026 Aurora Trout entries. Rules added here never claim a worksheet row.
Sources: FMZ chapters and the current orders at
https://www.ontario.ca/page/ontario-fishery-regulations-variation-orders
and https://www.ontario.ca/page/fishing-notices-and-updates.
"""
import re

WORKBOOK = 'ffc6422332d3d18c0e2b901456cf1ac3a2883c37c1c5baa76162fbf1ac7c58fc'
# Schedule A (angling), checked against the annual guide, including the zone's
# list of absent species. Specific additional opportunities can supersede these.
CLOSED = {
    '1': 'Atlantic Salmon|Bass|Brown Trout|Channel Catfish|Crappie|Muskellunge|Pacific Salmon|Rainbow Trout|Splake|Sunfish',
    '2': 'Atlantic Salmon|Channel Catfish|Crappie|Pacific Salmon',
    '3': 'Atlantic Salmon|Brown Trout|Channel Catfish|Crappie|Muskellunge|Pacific Salmon|Rainbow Trout',
    '4': 'Atlantic Salmon|Brown Trout|Channel Catfish|Pacific Salmon',
    '5': 'Atlantic Salmon|Channel Catfish|Pacific Salmon',
    '7': 'Channel Catfish|Crappie|Muskellunge',
    '8': 'Atlantic Salmon|Brown Trout|Channel Catfish|Crappie|Muskellunge|Pacific Salmon',
    '12': 'Pacific Salmon',
    '13': 'Brook Trout|Splake',
    '14': 'Brook Trout|Splake',
    '17': 'Splake',
    '19': 'Brook Trout|Splake',
    '20': 'Brook Trout|Splake',
}

AURORA = {
    # Name in the order, sanctuary ID, unique water in the location table.
    'Carol Lake': ('s107035793', '16-6793-52707'),
    'Lake 21': ('s107035831', '17-5035-52741'),
    'Sorley Lake': ('s319532814', '17-3861-51468'),
}
# Keep the guide readable but require explicit resolution before giving a status.
DISPUTES = {
    'fish-2026-1-507': 'The FMZ 18 guide and the posted variation order disagree on the minimum size. Confirm the applicable muskellunge size with the ministry before retaining one.',
    'fish-2026-1-523': 'The FMZ 19 summary lists a Sport limit. The online order does not give the same numeric detail. Confirm the Atlantic Salmon quota with the ministry.',
    'guide-2026-19-brook-trout': 'The guide lists a year-round closure. The posted order gives a different end date and no quota. Check with the ministry before fishing.',
}
PIN = 'The workbook sanctuary point conflicts with the published longitude. Check the official description and confirm the location with the ministry.'


def reconcile(edition, locations):
    if edition['sha256'] != WORKBOOK:
        raise ValueError('New fishing extract. Recheck the 2026 notices, zone orders and map references first.')
    rules = edition['rules']
    by_id = {r['id']: r for r in rules}
    quality = edition['quality']
    year = [[edition['from'], edition['through']]]
    for zone, names in CLOSED.items():
        for name in names.split('|'):
            key = re.sub('[^a-z]+', '-', name.lower())
            if name == 'Bass':
                name = 'Largemouth and Smallmouth Bass or any combination'
            if any(r['kind'] == 'zone' and r['zone'] == zone and r['species'] == name for r in rules):
                raise ValueError('Unexpected zone entry ' + name)
            rule = {'id': f'guide-2026-{zone}-{key}', 'zone': zone, 'kind': 'zone', 'species': name,
                    'season': 'Closed all year', 'mode': 'closed', 'windows': year, 'limits': [],
                    'requirements': [], 'source': 'fmz-'+zone if zone in ('3', '19') else 'order-'+zone}
            rules.append(rule)
            by_id[rule['id']] = rule
    quality['addedZoneClosures'] = sum(len(v.split('|')) for v in CLOSED.values())
    # Retain the workbook link and row numbers so the retired limit is traceable.
    perch = by_id['fish-2026-6-413']
    if perch['link'] != 'w125208899' or perch['rows'] != [413, 414, 415]:
        raise ValueError('Check the Whitefish Lake exception')
    perch.update(limits=[], source='fish-notices', requirements=[
        'The Whitefish Lake yellow perch exception was removed for 2026. Use the FMZ 6 limits.'])
    quality['retiredLimitRows'] = perch['rows']
    waters = {r['id']: r for r in locations['waters']}
    bait = 'Do not use live fish as bait or possess them for that purpose.'
    for name, (link, water) in AURORA.items():
        sanctuary, = (r for r in rules if r.get('link') == link)
        if sanctuary['zone'] != '10' or not sanctuary['area'].startswith(name):
            raise ValueError('Check the rotating Aurora Trout waters')
        sanctuary['requirements'].append(bait)
        waters[water]['links'].append(link)
        added = {'id': 'notice-2026-10-'+link, 'zone': '10', 'kind': 'opportunity',
                 'species': 'Aurora Trout', 'season': 'August 1 to October 15', 'mode': 'open',
                 'windows': [['2026-08-01', '2026-10-15']], 'limits': ['S - 1', 'C - 0'],
                 'requirements': [bait, 'Include this fish in the combined trout and salmon limit.'],
                 'source': 'fish-notices', 'area': sanctuary['area'], 'link': link}
        if name == 'Carol Lake':
            # No marker for the sanctuary. Neither substitute a lake centre nor
            # silently move the point. Keep the named water's separate location.
            locations['sanctuaries'][link] = []
            quality['withheldSanctuaryLocations'] = [link]
            sanctuary['review'] = added['review'] = PIN
        rules.append(added)
    for key, reason in DISPUTES.items():
        by_id[key]['review'] = reason
    quality['addedAuroraTroutSeasons'] = len(AURORA)
    quality['reviewRequired'] = [r['id'] for r in rules if r.get('review')]
