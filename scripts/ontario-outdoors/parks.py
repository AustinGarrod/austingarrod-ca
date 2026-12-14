"""Apply the 2026 protected-area register to the local guide.

The keys below are schedules in Part 3 of O. Reg. 663/98. The separate timing and
licence provisions come from O. Reg. 665/98, Parts XIV and XV. Both consolidations
were checked at the e-Laws currency date of 27 November 2026. A schedule references
a legal description, and often does not cover the whole park.
"""
import json
from collections import Counter
from import_fishing import DEFAULT_DATA as DATA, write
from park_access import ACCESS_SOURCES, add_access

AREAS = {
    1: 'park-lake-superior',
    2: 'park-presqu-ile',
    3: 'park-rondeau',
    4: 'on-norfolk-county',
    5: 'park-darlington',
    6: 'park-mcrae-point',
    7: 'on-scugog-township-of',
    8: 'park-polar-bear',
    9: 'park-obatanga',
    10: 'park-chapleau-nemegosenda-river',
    11: 'park-mississagi-river',
    12: 'park-nagagamisis',
    13: 'park-fushimi-lake',
    14: 'park-rock-point',
    15: 'park-winisk-river',
    16: 'park-point-farms',
    17: 'park-lake-of-the-woods',
    18: 'park-the-shoals',
    19: 'park-makobe-grays-river',
    20: 'park-pretty-river-valley',
    # Schedule 21 revoked.
    22: 'park-aubrey-falls',
    23: 'park-silver-falls',
    24: 'park-wanapitei',
    25: 'park-kashabowie',
    26: 'park-la-cloche',
    27: 'park-little-abitibi',
    28: 'park-opeongo-river',
    29: 'park-westmeath',
    # Schedule 30 revoked.
    31: 'park-larder-river-waterway',
    32: 'park-oxtongue-river-ragged-falls',
    33: 'park-restoule',
    34: 'park-sandpoint-island',
    35: 'park-south-bay',
    36: 'park-w-j-b-greenwood',
    37: 'park-french-river',
    38: 'park-bonnechere-river',
    39: 'park-grundy-lake',
    40: 'park-kawartha-highlands',
    41: 'park-lower-madawaska-river',
    42: 'park-algonquin',
    43: 'park-lake-st-peter',
    44: 'park-missinaibi',
    45: 'park-steel-river',
    46: 'park-sturgeon-river',
    47: 'park-turtle-river-white-otter-lake',
    48: 'park-obabika-river',
    49: 'park-solace',
    50: 'park-little-current-river',
    51: 'park-albany-river',
    52: 'park-biscotasi-lake',
    53: 'park-black-creek',
    54: 'park-the-massasauga',
    55: 'park-brightsand-river',
    56: 'park-dana-jowsey-lakes',
    57: 'park-fawn-river',
    58: 'park-kopka-river',
    59: 'park-la-motte-lake',
    60: 'park-laverendrye',
    61: 'park-otoskwin-attawapiskat-river',
    62: 'park-ottawa-river',
    63: 'park-pipestone-river',
    64: 'park-severn-river',
    65: 'park-upper-madawaska-river',
    66: 'park-nakina-moraine',
    67: 'park-charleston-lake',
    68: 'park-wabakimi',
    # Schedule 69 revoked.
    70: 'park-silent-lake',
    71: 'park-big-east-river',
    72: 'park-temagami-river',
    73: 'park-mashkinonje',
    74: 'park-halfway-lake',
    75: 'park-puzzle-lake',
    76: 'park-spanish-river',
    77: 'park-kap-kig-iwan',
    78: 'park-queen-elizabeth-ii-wildlands',
    79: 'park-englehart-river-fine-sand-plain-and-waterway',
    80: 'park-west-montreal-river',
    81: 'park-black-sturgeon-river',
    82: 'park-ruby-lake',
    83: 'park-widdifield-forest',
    84: 'park-little-white-river',
    85: 'park-blind-river',
    86: 'park-north-channel-inshore',
    87: 'park-aubinadong-river',
    88: 'park-nimoosh',
    89: 'park-pukaskwa-river',
    90: 'park-mississagi',
    91: 'park-pancake-bay',
    92: 'park-woman-river-forest',
    93: 'park-wenebegon-river',
    94: 'park-matinenda',
    95: 'park-alexander-lake-forest',
    96: 'park-amable-du-fond-river',
    97: 'park-jocko-rivers',
    98: 'park-goulais-river',
    99: 'park-algoma-headwaters',
    100: 'park-aubinadong-nushatogaini-rivers',
    101: 'park-east-english-river',
    102: 'park-sandbar-lake',
    103: 'park-blue-lake',
    104: 'park-west-english-river',
    105: 'park-eagle-dogtooth',
    106: 'park-st-raphael',
    107: 'park-magnetawan-river',
    108: 'park-noganosh-lake',
    109: 'park-gull-river',
    110: 'park-obonga-ottertooth',
    111: 'park-whitesand',
    112: 'park-batchawana-river',
    113: 'park-ogoki-river',
    114: 'park-abitibi-de-troyes',
    115: 'park-egan-chutes',
    116: 'park-esker-lakes',
    117: 'park-greenwater',
    118: 'park-ivanhoe-lake',
    119: 'park-barron-river',
    120: 'park-bissett-creek',
    121: 'park-bon-echo',
    122: 'park-chiniguchi-waterway',
    123: 'park-grant-s-creek',
    124: 'park-groundhog-river-waterway',
    125: 'park-killarney-lakelands-and-headwaters',
    126: 'park-killarney',
    127: 'park-mattawa-river',
    128: 'park-river-aux-sables',
    129: 'park-rushbrook',
    130: 'park-white-lake',
    131: 'park-lake-of-the-woods',
    132: 'park-beekahncheekahmeeng-deebahncheekayweehn-eenahohnahnuhn',
    133: 'park-kahnahmaykoosayseekahk',
    134: 'park-pahngwahshahshk-ohweemushkeeg',
    135: 'park-sahkeesuhkuh-weesuhkaheegahn',
    136: 'park-weeskayjahk-ohtahzhoganeeng',
    137: 'park-queen-elizabeth-the-queen-mother-mnidoo-mnissing',
    138: 'park-woodland-caribou',
    139: 'park-alfred-bog',
    140: 'park-macgregor-point',
    141: 'park-boyne-valley',
}
PARTIAL = {1, 3, 4, 7, 8, 9, 10, 12, 13, 17, 18, 33, 39, 41, 42, 44, 54, 67, 68, 70,
           73, 74, 77, 90, 91, 97, 102, 103, 116, 117, 118, 121, 126, 127, 130, 131, 137, 138, 140, 141}
SPECIAL = {
    1: ('115', 'Only the scheduled part of the park is eligible. Moose dates differ by residency. Separate dates cover ruffed, spruce and sharp-tailed grouse and varying hare. Check the park notice for the current year.'),
    2: ('109', 'Migratory game birds require a small game licence, a park permit and a rented location. Only Monday, Wednesday, Friday or Saturday falls within the park schedule. The cut-off is December 23 or the species closing date, whichever is earlier.'),
    3: ('109', 'For migratory game birds, confirm the park permit and small game licence. The listed days within the season are Monday, Wednesday, Friday and Saturday. A rented location is required in the park portion described in paragraph 1.'),
    4: ('109', 'The permitted area in Schedule 4 is a designated part of Norfolk, separate from the rest of Long Point Provincial Park. A small game licence and local licence or permit are required for migratory game birds.'),
    5: ('113', 'Migratory game bird dates are limited to open periods in September through December. Only Monday, Wednesday, Friday and Saturday morning through noon are listed. Confirm additional site, occupancy and parking conditions with the park.'),
    6: ('112', 'Migratory game bird dates start no earlier than the Tuesday after the second Monday of October. Sundays are excluded. The species season and small game licence requirements apply.'),
    7: ('109–110', 'The Scugog Island Provincial Hunting Area has a separate licence or permit requirement for ring-necked pheasants. Check section 110(b) for other licensed game on the designated Crown land.'),
    8: ('114', 'The exception for migratory game birds, sharp-tailed grouse and ptarmigan is limited to registered guests of Shagamu River Camp or Sutton River Camp with a small game licence. Check the park office about entry conditions.'),
    14: ('112', 'The migratory game bird provision starts on the third Saturday in October, excludes Sundays and ends with the species season. A small game licence is required.'),
    16: ('111', 'The small game licence exception is limited to the overlap of the wildlife season with October 15 through the last day of February.'),
    17: ('112', 'This schedule covers migratory game birds during their open season under a small game licence. Check Schedule 131 separately for other game.'),
    29: ('112', 'The provincial park exception is for migratory game birds during their open season under a small game licence.'),
    40: ('110.1', 'The two possible periods are January 1 through the Thursday before Victoria Day, and September 1 through December 31. Use only the overlap with the species season. Includes licensed game mammals, game birds, migratory game birds and eligible furbearers. The furbearer exception excludes wolf and coyote.'),
    42: ('110(c)', 'The McRae Addition in Eyre Township has an exception for licensed game mammals, game birds and migratory game birds during the species season. Bruton and Clyde have separate conditions.'),
    131: ('110(c)', 'The exception covers licensed game mammals, game birds and migratory game birds during the applicable open season. The area described by Schedule 17 has a different provision.'),
}

def provision(number):
    if number in SPECIAL:
        return SPECIAL[number]
    if number in (9, 12, 13):
        return '110(a)', ('Licensed game mammals, game birds and migratory game birds are limited to the overlap '
                          'of the open season with September 15 through the following May 15.')
    if 132 <= number <= 136:
        return '110.2', 'Check the wildlife licence for the authorized species and the open season for the scheduled area.'
    if not (number in (10, 11, 15, 41) or 18 <= number <= 28 or 31 <= number <= 39 or number >= 43):
        raise ValueError('Unknown park schedule')
    notice = ('For licensed game mammals, game birds and migratory game birds the start is the later of '
              'September 15 and the species opening date. The species closing date still applies.')
    if number in (10, 44):
        notice += ' The part in the Chapleau Crown Game Preserve is excluded.'
    if number in (39, 41):
        notice += ' Posted no-hunting sections are excluded.'
    return '110(b)', notice


def update(folder=DATA):
    authorities = {x['id']: x for x in json.loads((folder/'authorities.json').read_text(encoding='utf8'))}
    sources = {x['id']: x for x in json.loads((folder/'sources.json').read_text(encoding='utf8'))}
    prohibitions = ('park-gibson-river', 'park-hardy-lake', 'park-short-hills')
    sources_to_rebuild = ({'protected-areas-act', 'park-seasons', 'park-superior-2026'}
                          | {key+'-alerts' for key in prohibitions} | ACCESS_SOURCES)
    for entry in authorities.values():
        entry['rules'] = [x for x in entry['rules'] if x['source'] not in sources_to_rebuild]
    authorities['local-high-park']['kind'] = 'municipal-park'

    def source(key, title, url, owner='ontario-parks'):
        sources[key] = {'id': key, 'title': title, 'url': url, 'scope': 'local:' + owner}

    for key, label, slug, phone in [('park-alfred-bog', 'Alfred Bog', 'alfredbog', '1-800-387-7011'),
                                   ('park-little-cove', 'Little Cove', 'littlecove', '519-389-9056')]:
        url = 'https://www.ontarioparks.ca/park/' + slug
        name = label + ' Provincial Park'
        source('directory-'+key, name, url, key)
        authorities.setdefault(key, {'id':key, 'name':name, 'kind':'park', 'complete':False, 'rules':[],
                                     'contact':url if key=='park-little-cove' else 'https://www.ontarioparks.ca/contact',
                                     'phone':phone, 'reference':url, 'research':{'date':'2026-12-13',
                                      'coverage':'candidate','source':'directory-'+key,'directory':'non-operating'}})
    source('protected-areas-act','Provincial Parks and Conservation Reserves Act · section 15',
           'https://www.ontario.ca/laws/statute/06p12')
    source('park-seasons','Ontario Regulation 665/98 · Hunting licences and designated areas',
           'https://www.ontario.ca/laws/regulation/980665')
    source('park-superior-2026','Lake Superior · 2026 park notices',
           'https://www.ontarioparks.ca/park/LakeSuperior/alerts','park-lake-superior')

    def rule(key, code, owner, applies, text, effect='note', **fields):
        item = authorities[key]
        item['rules'].append(dict(id=key+'-'+code, activity='hunting', effect=effect,
                                  applies=applies, text=text, source=owner, **fields))

    for key in prohibitions:
        item = authorities[key]
        slug = key.removeprefix('park-').replace('-', '')
        source(key+'-alerts', item['name']+' · Prohibited activities',
               'https://www.ontarioparks.ca/park/'+slug+'/alerts', key)
        rule(key, 'hunting-notice', key+'-alerts', 'Park notice · Prohibited activities',
             'Ontario Parks lists hunting as prohibited in this park.', 'closed')
        item['research'].update(coverage='partial', date='2026-12-14')

    for number, key in AREAS.items():
        section, detail = provision(number)
        label = 'Designated portion' if number in PARTIAL else 'Scheduled area'
        rule(key, 'schedule-'+str(number), 'park-seasons',
             f'{label} · Schedule {number}, Part 3 · section {section}', detail)
        item = authorities[key]
        item['research']['coverage'] = 'partial'
        item['research']['date'] = '2026-12-13'
    rule('preserve-himsworth','lot-6','park-seasons','North Himsworth · section 102.1',
         'The regulatory exception is specific to Lot 6, Concession XVIII. Confirm its surveyed limits and applicable conditions with the ministry.')
    rule('park-algonquin', 'bruton-clyde', 'park-seasons', 'Bruton and Clyde · sections 118–120',
         'Separate Crown land conditions and geographic exclusions apply. During the open deer or moose season, check regulated hunting camp eligibility and any other authorization directly with the park.')
    rule('park-lake-superior', 'notice-26', 'park-superior-2026', 'Park notice for 2026',
         'Within the designated area, the listed grouse and hare period is October 17 to December 15. Adult and calf moose dates are October 17 to November 15 for residents and October 19 to November 15 for non-residents. Check the area description and temporary trail closures.',
         **{'from':'2026-01-01','through':'2026-12-31'})
    for key, item in authorities.items():
        if item['kind'] == 'park':
            rule(key, 'provincial', 'protected-areas-act', 'Provincial parks · section 15',
                 'Recreational hunting is prohibited unless a legal exception covers the area and activity. Verify the exact boundary, species, dates and park requirements. A wildlife unit season alone is insufficient.', 'restricted')
        if item['kind'] == 'reserve':
            rule(key, 'provincial', 'protected-areas-act', 'Conservation reserves · section 15',
                 'Check for prohibitions under provincial wildlife regulations. The general presumption for conservation reserves does not override closures, access restrictions or licence conditions.')
    add_access(authorities, source)
    counts = Counter(item['kind'] for item in authorities.values())
    if counts['park'] != 344 or counts['reserve'] != 306 or len(AREAS) != 138:
        raise ValueError('Reconcile the current park and area register')
    write(folder/'authorities.json', list(authorities.values()))
    write(folder/'sources.json', list(sources.values()))
    print(f"{counts['park']} provincial parks, {counts['reserve']} reserves and {len(AREAS)} active schedule references")


if __name__ == '__main__':
    update()
