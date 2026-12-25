"""Section boundaries summarized from FMZ species and water exceptions.

The OGF export cuts several descriptions off at 255 characters. The keys
identify those particular source records, never a general proximity match.
Do not shorten the reach a user is asked to confirm.
"""

WABIGOON = ('Wabigoon Lake (49°44′09″N, 92°43′52″W) — includes Butler, Larson, Mile, Olsen, Paulson '
            'and Trap lakes in this system.')
WINNIPEG = ('Winnipeg River system — Lake of the Woods outlet to Manitoba. Includes the English River '
            'upstream to Caribou Falls Dam, MacFarlane River to Ena Lake Dam and the lakes Big Sand, '
            'Eaglenest, Gun, Hidden, Little Sand, Lost, Middle, Muriel, Pistol, Roughrock, Swan and Tetu.')
WHITEFISH = ('Whitefish Bay, including the bays of Regina, Snake, Boot, Ghost, Brule, Devils, Atikaminike, '
             'Camp, Cloverleaf, Log, Reedy, Willow and Sammons, and the inlets of Knickerbocker, Louis, '
             'Cross and Alfred')
SOUND = ('Oak Point → Jones Islands lighthouse → Gordon Rocks lighthouse → northern tip of Snake Island '
         '→ Snug Island lighthouse → due east to the mainland')
SECTIONS = {
    'w125208706': 'Northwestern FMZ 2 — from Manitoba at 52°35′N go east to 93°50′W, south to 52°10′N, '
                  'east to 92°10′W and south to the zone boundary. Follow it west to Manitoba and return '
                  'north. Includes all waters of Woodland Caribou Provincial Park.',
    'w125208768': 'Sydney Lake Area — North Kenora Pilot Project, FMZ 4. Trace the Manitoba border, '
                  'the English River system’s south shore (including Goshawk and Tourist lakes) to '
                  'Separation Rapids Bridge, South Pakwash Road to Leano Lake, then the south edge '
                  'of Woodland Caribou Provincial Park back to Manitoba.',
    'w125208357': 'Lac Seul — includes all connected waters such as Broad Lake, Sunlight Lake, Root River, '
                  'Vaughan (Whitefish) Lake and Lost Lakes. On the Wenasaga River use the stretch from '
                  'the first rapids above Lac Seul downstream about 3 km to the last islands.',
    'w125208761': 'Red Lake and Gullrock system — above Snowshoe Dam on the Chukuni River. Includes '
                  'Red, Gullrock, Keg, Ranger and Two Island lakes, the Chukuni between them and all inflows.',
    'w125208849': WINNIPEG,
    'w125432051': WINNIPEG,
    'w322135988': WABIGOON,
    'w125208844': WABIGOON,
    'w125208795': 'Lake of the Woods — excludes Clearwater, Deception, Woodchuck and Echo bays, '
                  'Kendalls Inlet, Cul de Sac Lake and ' + WHITEFISH + '.',
    'w125208850': 'Lake Superior tributaries in FMZ 6 — use reaches below these points. Current River '
                  'below Boulevard Lake Dam, Coldwater Creek below Ouimet Canyon Road, Spring Creek below '
                  'Dorion Fish Culture Station, Wolf River below the lower falls, Black Sturgeon below the '
                  'dam, and the entire Nipigon River including Jessie, Polly and Helen lakes. For other '
                  'tributaries from Pigeon to Nipigon use the stretches below highways 61 and 11/17, '
                  'including Sibley and Black Bay peninsulas and all islands.',
    'w125208868': 'Lake Nipigon — Ombabika and Wabinosh bays, their inflows up to the first barrier, '
                  'Little Jackfish below the centre of the CN rail bridge and Wabinosh River below Wabinosh Lake.',
    'w125208870': 'Lake Nipigon — includes tributaries up to the first lake, dam, rapids or falls. '
                  'Includes the entire stream where none of those features occurs.',
    'w125208881': 'Nipigon River and Bay — from Alexander Falls Dam in FMZ 6 to Nipigon Bay in FMZ 9. '
                  'Includes the bay north of the line from Simpson Island (48°49′48″N, 87°40′40″W) '
                  'to the mainland (48°51′21″N, 87°38′47″W).',
    'w125208902': 'Lake Superior tributaries in FMZ 7 — below the falls on Jackfish (49°03′N, 88°06′W), '
                  'Jackpine (Wilson’s Falls), Cypress (48°57′N, 87°50′W), its west tributary (48°57′N, 87°51′W), '
                  'Gravel (48°55′26″N, 87°41′46″W), Little Gravel (48°56′01″N, 87°46′36″W) and McKellar '
                  '(150 m north of Hwy 17). Also Steel below Golden Staircase and Prairie below the first '
                  'hydro line north of Superior. For other streams use Hwy 17 downstream between Nipigon’s '
                  'east shore and Camp 81 Road and from Whitesand (included) to Pic’s west shore. Between '
                  'Camp 81 Road and Whitesand use the first hydro line north of Superior downstream. From '
                  'Pic through Michipicoten, fishery boundaries run up to the first falls, rapids, dam or '
                  'lake, or the entire stream if none occurs.',
    'w125208987': 'Pukaskwa National Park — surrounding waters east of the Thunder Bay–Algoma district line '
                  'and south of the westward extension of Knowles Township’s south edge. Includes Pokei Creek, '
                  'Gibson and Jarvey lakes, Coronation Creek and Lake, Warbedeelius and Soulier lakes and '
                  'the Algoma tributaries of the Pukaskwa River.',
    'w125209007': 'East of Pukaskwa National Park — from Legarde Township’s southwest corner head west '
                  'along its southeast boundary extension to the park, north to its northeast corner, '
                  'east to and along Memaskwash’s north boundary, south on the east borders of Memaskwash '
                  'and Charbonneau, west on Charbonneau’s south border, then south along the eastern edges '
                  'of Keating Additional and Legarde Additional to the start. Includes Little Beaver Lake, '
                  'Coronation Creek and Lake and their Keating tributaries, plus Farewell Creek tributaries '
                  'in Legarde. Excludes East Pukaskwa Lake.',
    'w125209124': 'Lake Superior tributaries listed under FMZ 10 — downstream of the falls on Montreal '
                  '(FMZ 9, 47°14′17″N, 84°38′42″W), Batchewana (46°59′13″N, 84°31′27″W) and Chippewa '
                  '(46°55′48″N, 84°25′31″W). Includes the Carp below the ford joining Carp River Weir Road '
                  'and Carp Road and the Harmony below the hydro crossing (46°51′03″N, 84°20′54″W). '
                  'From the FMZ 7/10 line to Montreal River’s north bank include streams up to the first '
                  'lake, falls, rapids or dam, or the entire stream if none occurs.',
    'w125209218': 'Lake Superior Provincial Park — also Redsky and Restoule (excluding Anjigami Lake), '
                  'Roy, Stoney, Sugananaqueb, Barnes, Beaudin, Bullock, Cannard, Greenwood, Grootenboer, '
                  'Labonte and Larson townships, and Home and Peever north of the Montreal River.',
    'w125209285': 'French River — south of Five Finger Rapids, west of Chaudière Dam to Hwy 69 bridge. '
                  'Includes Wolseley Bay, North Channel, 18 Mile Bay, Ranger Bay and Dry Pine Bay to Hwy 607 bridge.',
    'w125209295': 'Lake Nipissing — includes French River to the Chaudière and Little Chaudière dams, '
                  'west bay in Haddo Township, northwest bay to MacPherson Creek falls and the entire West '
                  'Arm including Cross Lake. From Nipissing include Sturgeon River to Sturgeon Falls dam, '
                  'Veuve River to the Caldwell Township chutes (lot 5, concession 1), Lavase River to '
                  'Champlain Park boat ramp in North Bay and South River to Hwy 654.',
    'w125209348': 'Big Sound of Parry Sound — bounded west by the line between Cadotte Point and Killbear '
                  'Provincial Park’s eastern tip, south by the Rose Point–Parry Island swing bridge. '
                  'Includes Parry Sound Harbour, Hay Bay, Deep Bay and Depot Harbour.',
    'w125209349': 'Big Sound of Parry Sound — Killbear Channel. East edge from Cadotte Point to Killbear '
                  'Provincial Park’s eastern tip. West edge from Cyril Point via the southern tip of Spruce '
                  'Island, lighthouse north of Nias Islands and southern tip of Rose Island to Liddon Point.',
    'w125209352': 'Georgian Bay — west and south of Killbear Channel. West edge runs Green Point → '
                  'Hertzberg Island (north tip) → Colin Rock → North Limestone Island (west tip) → Sandy '
                  'Island (southwest tip) → largest Umbrella Island (north tip) → Frying Pan Island '
                  '(north tip) → Sans Souci Island (south tip) → Mainland Point. East edge runs ' + SOUND +
                  ' and the Rose Point–Parry Island swing bridge. Includes Five Mile Bay and the waters '
                  'around McLaren and Isabella islands.',
    'w125209378': 'Lake Huron North Channel — west of the north tip of Cape Smith to the south tip of '
                  'Red Rock Point, and east of the south tip of Mary Point to the north tip of Cape Roberts.',
    'w129595301': 'Big Sound of Parry Sound — west of Killbear Channel. East edge runs Cyril Point → '
                  'Spruce Island (southwest tip) → lighthouse north of Nias Islands → Liddon Point. '
                  'West edge runs ' + SOUND + '.',
    'w125208660': 'Saugeen River — from the south edge of Brockton Concession 2 SDR bridge to the '
                  'west edge of the concrete abutments below Denny’s Dam.',
    'w125209558': 'Grand River — West Garafraxa 2nd Line to Scotland Street in Fergus and Fergus Tower '
                  'Street to Bissell Dam. Three more reaches start 100 m below and end 100 m above their '
                  'respective landmarks. From Elora Gorge Conservation Area south boundary bridge to '
                  'Pilkington 8th Line, then from the 8th Line bridge to the Pilkington–Woolwich boundary, '
                  'then from that boundary to Hwy 86 bridge.',
    'w125209568': 'Lake Simcoe, Lake Couchiching, Green River and Trent Canal system — includes tributaries, '
                  'the stretch downstream from Couchiching to Lock 42, the Trent Canal in Brock and Ramara, '
                  'and Severn River and tributaries from Couchiching to Wasdell Falls except Black River. '
                  'Applies within York, Durham, Simcoe County and Muskoka.',
    'w125209606': 'Balsam Lake — Bexley Township. Includes Gull River to Coboconk dam, Rosedale River '
                  'from the Trent dam at Rosedale up to Balsam Lake and Trent Canal from the upstream '
                  'Rosedale lock to Rosedale River, plus the canal between Balsam and Mitchell lakes.',
}
