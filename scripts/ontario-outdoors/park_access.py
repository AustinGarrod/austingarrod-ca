"""Site crosswalks for O. Reg. 347/07 s.31 and Schedule 1, 346/07 s.5 and
Schedule 2, and 688/21. Checked against e-Laws current to 2026-11-27.
These are access conditions. They never establish a fishing or hunting season.
"""
from collections import Counter

GENERAL = 'park-general'
WILDERNESS = 'park-wilderness'
CONSERVATION = 'ca-conduct'
ACCESS_SOURCES = {GENERAL, WILDERNESS, CONSERVATION}

# Keep statutory item numbers even where a directory name differs. In particular
# compare Schedule 1 items 63, 66, 79 and 93 with the current park directory.
BOATING = {
    1: 'park-abitibi-de-troyes',
    2: 'park-albany-river',
    3: 'park-alexander-lake-forest',
    4: 'park-algoma-headwaters',
    5: 'park-algonquin',
    6: 'park-arrow-lake',
    7: 'park-aubrey-falls',
    8: 'park-barron-river',
    9: 'park-big-east-river',
    10: 'park-biscotasi-lake',
    11: 'park-bissett-creek',
    12: 'park-black-sturgeon-river',
    13: 'park-blind-river',
    14: 'park-brightsand-river',
    15: 'park-centennial-lake',
    16: 'park-chapleau-nemegosenda-river',
    17: 'park-charleston-lake',
    18: 'park-cranberry-lake',
    19: 'park-daisy-lake-uplands',
    20: 'park-dana-jowsey-lakes',
    21: 'park-eagle-dogtooth',
    22: 'park-east-english-river',
    23: 'park-englehart-river-fine-sand-plain-and-waterway',
    24: 'park-esker-lakes',
    25: 'park-fawn-river',
    26: 'park-five-mile-lake',
    27: 'park-french-river',
    28: 'park-frontenac',
    29: 'park-fushimi-lake',
    30: 'park-goulais-river',
    31: 'park-grant-s-creek',
    32: 'park-gravel-river',
    33: 'park-greenwater',
    34: 'park-groundhog-river-waterway',
    35: 'park-gull-river',
    36: 'park-halfway-lake',
    37: 'park-ivanhoe-lake',
    38: 'park-kashabowie',
    39: 'park-kawartha-highlands',
    40: 'park-kettle-lakes',
    41: 'park-killarney-lakelands-and-headwaters',
    42: 'park-kopka-river',
    43: 'park-la-cloche',
    44: 'park-la-motte-lake',
    45: 'park-laverendrye',
    46: 'park-larder-river-waterway',
    47: 'park-lake-superior',
    48: 'park-little-abitibi',
    49: 'park-little-white-river',
    50: 'park-magnetawan-river',
    51: 'park-makobe-grays-river',
    52: 'park-matinenda',
    53: 'park-missinaibi',
    54: 'park-mississagi',
    55: 'park-mississagi-delta',
    56: 'park-mississagi-river',
    57: 'park-nagagamisis',
    58: 'park-nimoosh',
    59: 'park-noganosh-lake',
    60: 'park-north-channel-inshore',
    61: 'park-obabika-river',
    62: 'park-obatanga',
    63: 'park-obonga-ottertooth',
    64: 'park-ogoki-river',
    65: 'park-ojibway',
    66: 'park-otoskwin-attawapiskat-river',
    67: 'park-pigeon-river',
    68: 'park-pipestone-river',
    69: 'park-pokei-lake-white-river-wetlands',
    70: 'park-pukaskwa-river',
    71: 'park-puzzle-lake',
    72: 'park-queen-elizabeth-ii-wildlands',
    73: 'park-restoule',
    74: 'park-river-aux-sables',
    75: 'park-ruby-lake',
    76: 'park-rushbrook',
    77: 'park-rushing-river',
    78: 'park-samuel-de-champlain',
    79: 'park-sandbar-lake',
    80: 'park-severn-river',
    81: 'park-silver-falls',
    82: 'park-sleeping-giant',
    83: 'park-solace',
    84: 'park-spanish-river',
    85: 'park-steel-river',
    86: 'park-st-raphael',
    87: 'park-sturgeon-river',
    88: 'park-the-shoals',
    89: 'park-turtle-river-white-otter-lake',
    90: 'park-wakami-lake',
    91: 'park-west-english-river',
    92: 'park-west-montreal-river',
    93: 'park-whitesand',
    94: 'park-winisk-river',
    95: 'park-winnange-lake',
}

CONDITIONS = {
    4: 'Excludes Ninegee, Groove, Firetrail, Lance and Nokomis Lakes and the north inlets of Goulais Lake.',
    5: 'Galeairy and Opeongo have no horsepower cap in this item. The 20 hp group covers Bonita, Cache, Canoe, Cedar, Kingscote, Kioshkokwi, Two Rivers, Little Cauchon, Rock, Smoke, Source, Tanamakoon, Tea and Whitefish. The 10 hp group covers Cauchon, Cauliflower, Grand, Joe, Manitou (formerly Wilkes), Madawaska, Travers, Little Joe, North Tea, Radiant, Rain and Tepee. A 6 hp maximum applies from the Tuesday after Labour Day through June’s last Thursday on Big Crow, Hogan, La Muir, Little Crow, Proulx, White Partridge and the Crow River between Proulx and Little Crow. Check item 5 for separate non-recreational exceptions.',
    17: 'Charleston Lake excludes Slim Bay, Mud Bay and the signed buoy enclosure in southwest Running Bay.',
    24: 'Only the P1621 addition is listed.',
    26: 'White Bark and Red Bark Lakes are excluded.',
    28: 'The listed exception is for electric motors on Big Salmon Lake.',
    29: 'Limited to Fushimi Lake.',
    30: 'The southern 12 km from Ice Water Creek to the park boundary is excluded.',
    33: 'Electric propulsion is listed throughout. The P1589 addition has a separate all-waters entry.',
    36: 'Limited to Halfway Lake.',
    37: 'Saw, Leah and Hall Lakes are excluded.',
    39: 'Check Figure 5 of the October 2008 park management plan for the permitted lakes. Overnight mooring is restricted under section 31(3), subject to the right of navigation.',
    40: 'Limited to Hughes Lake.',
    42: 'Only waters in the Ontario’s Living Legacy addition are listed.',
    45: 'Exclusions include the Granite River reach between Saganaga and Granite, Maraboeuf (Cross Bay and Devil’s Elbow included), Gneiss, Granite and Clove Lakes, and the Pine River reach between Clove and Magnetic.',
    46: 'The entry lists all waters with a separate condition of at most 10 hp on Clear Lake.',
    47: 'The recreational exception lists Sand Lake at up to 10 hp. A separate occupational exception applies.',
    51: 'Limited to Alexander Lake.',
    53: 'In Little Missinaibi W1, access is limited to tourist outfitters and their clients. Two Missinaibi River reaches are excluded June 15 through August 31, from Quittagene Rapids to Camp 95 bridge and from Thunder House Falls to the Opasatika River.',
    54: 'Christman Lake is excluded.',
    57: 'Limited to Nagagamisis Lake.',
    61: 'Excludes Wakimika Lake, the W2 wilderness zone of Wakimika River and Obabika River NE4.',
    73: 'Check the seasonal limits on Stormy Lake, Clear Lake and the Restoule River. Item 73 lists 10 hp from May 1 through Thanksgiving Monday and 40 hp from the next day through April 30.',
    78: 'Moore Lake only, with a 10 hp maximum.',
    82: 'Marie Louise Lake only, with a 10 hp maximum.',
    89: 'Only the P2304 addition is listed.',
    90: 'Imakaw and Efby Lakes are excluded.',
}

WILD_BOATING = {
    1: ('park-kesagami', 'The rating limit in the schedule is 25 hp.'),
    2: ('park-killarney', 'Baie Fine is limited to access zones. The other listed lakes have specific ownership, commercial tourism, lodge or occupational conditions. Check each subentry before planning access.'),
    3: ('park-polar-bear', 'There are specific eligibility and guiding requirements. Check the operator and area conditions with the park.'),
    4: ('park-lady-evelyn-smoothwater', None),
    5: ('park-opasquia', None),
    6: ('park-quetico', 'The time-limited guiding provision ended before 2016. A separate occupational exception does not establish recreational motor access.'),
    7: ('park-woodland-caribou', None),
}


def add_access(authorities, source):
    source(GENERAL, 'O. Reg. 347/07 · Provincial park access and boating',
           'https://www.ontario.ca/laws/regulation/070347')
    source(WILDERNESS, 'O. Reg. 346/07 · Wilderness park travel',
           'https://www.ontario.ca/laws/regulation/070346')
    source(CONSERVATION, 'O. Reg. 688/21 · Conservation area conduct',
           'https://www.ontario.ca/laws/regulation/210688', 'conservation-areas')

    def note(site, origin, suffix, label, text, activity='both'):
        authorities[site]['rules'].append({
            'id': site+'-'+suffix, 'source': origin, 'activity': activity,
            'effect': 'note', 'applies': label, 'text': text,
        })

    items = {key: i for i, key in BOATING.items()}
    wild = {key: (i, details) for i, (key, details) in WILD_BOATING.items()}
    if (len(items) != 95 or set(BOATING) != set(range(1, 96)) or len(wild) != 7
            or set(items) & set(wild) or not set(CONDITIONS) <= set(BOATING)
            or any(authorities[key]['kind'] != 'park' for key in set(items) | set(wild))):
        raise ValueError('Reconcile the park boating schedules')
    total = Counter()
    for key, area in authorities.items():
        if area['kind'] == 'authority':
            total['authorities'] += 1
            note(key, CONSERVATION, 'ca-access', 'Conservation areas · sections 2, 6 and 12',
                 'Use designated entrances, obey closures and obtain a permit for designated day-use areas. These rules exclude sites operated or managed by others under an agreement with the authority. Confirm who runs this property.')
            note(key, CONSERVATION, 'ca-wade', 'Wading and boats · sections 8 and 9',
                 'Where the regulation applies, wading is limited to designated places and times. Boats are restricted to designated waters. A power boat also requires the authority’s permit.', 'fishing')
            note(key, CONSERVATION, 'ca-wildlife', 'Wildlife · section 5(a)',
                 'Where the regulation applies, the authority’s permit is required for hunting. Confirm that this property is available and check its permit conditions.', 'hunting')
        if area['kind'] != 'park':
            continue
        note(key, GENERAL, 'visit', 'Park access · sections 1, 8 and 14',
             'Check posted closures and entry permits. At operating parks, staying beyond closing time requires a valid park permit.')
        note(key, GENERAL, 'ice', 'Ice shelters and boats · sections 27 and 30',
             'Check authorization before leaving boats or ice shelters unattended. Keep boats out of marked swimming areas and off adjoining beaches.', 'fishing')
        label = 'Power boats · section 31'
        if key in items:
            total['scheduled'] += 1
            i = items[key]
            label += f' and Schedule 1, item {i}'
            if i in CONDITIONS:
                detail = 'The scheduled exception has conditions. '+CONDITIONS[i]
            elif i in (63, 66, 93):
                variant = {63: 'Obongo Ottertooth', 66: 'Ottoskwin-Attawapiskat River', 93:'Whitesandr'}[i]
                detail = f'The schedule lists all waters under “{variant}”. Confirm the name and boundary with the park before relying on this entry.'
            else:
                detail = 'The Schedule 1 exception covers all waters in this entry. Confirm local restrictions and closures.'
        else:
            detail = 'Power boats, including electric motors, are generally prohibited. Check exceptions for waters extending outside the regulated boundary and for wilderness parks.'
        note(key, GENERAL, 'boat', label, detail, 'fishing')
        if key in wild:
            total['wilderness'] += 1
            item, term = wild[key]
            term = term or 'The row covers all waters without an additional Schedule 2 restriction.'
            note(key, WILDERNESS, 'travel', f'Wilderness travel · sections 2–5 and Schedule 2, item {item}',
                 term+' An applicable mechanized travel exception is still needed. Confirm park management zones and any superintendent conditions first.')
    if total != Counter(scheduled=95, wilderness=7, authorities=36):
        raise ValueError('Review conservation area or wilderness coverage')
