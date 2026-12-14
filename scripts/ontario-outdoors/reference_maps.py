"""Reproduce the bundled planning maps from pinned public-data extracts.

Pass a directory of the named GeoJSON files below. Only geometry, place names,
identifiers and public access attributes are used. Keep interpretations separate.
A later full-resolution Ontario export can replace each layer with boundaries.py.
"""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
import json
import re
import unicodedata

from boundaries import DEFAULT_DATA, SOURCES, CREDIT, build, write, slug

CANADA = 'https://www.canada.ca/en/environment-climate-change/services/national-wildlife-areas/protected-conserved-areas-database.html'
FED_CREDIT = 'Contains information licensed under the Open Government Licence – Canada.'
OW = 'https://github.com/OpenWoodsMap/open-woods-map/blob/519f016ef205a2e984d28cb538fc4ef310d1ad82/data/on/overlays/'
FMZ = 'https://github.com/kaso1978/fish-season-finder/blob/65e9767f7f2dcdbeaa00d47e4b43e8b9a09c52ad/boundaries/fmz_app_2026-10-22.geojson'
MUN = 'https://github.com/yangg1224/MMAH-Hub/blob/e6b0668b76f7495fd1fa8477b591a86447998422/dist/municipalities.geojson'
# Buffer widths are conservative UI cautions, not estimates of legal accuracy.
# The FMZ extract retains four decimals with 0.0015 degree line simplification.
# LIO WMUs were thinned at 0.002 degrees both upstream and in the export.
FILES = {
    'fmz': ('fmz', 'a7ae41dd40af95e940895b28912d95b49310e109b97b80b447a440da4f1c2eec', 20, 200),
    'wmu': ('wmu', '479a5c376151b0b1b401c0816353674d8d14c1ae34a1e75d502165935202f1d2', 151, 500),
    'municipality': ('municipalities', '7a04c66a6842647e980d0a4429795c498166dded3e762c01b3a6d3ccf0b2e961', 414, 300),
    'upper': ('municipalities', '7a04c66a6842647e980d0a4429795c498166dded3e762c01b3a6d3ccf0b2e961', 30, 300),
    'park': ('parks', 'ca11fe562584a213acad0ebfd65506094a674e86cb8a931b36d8e24cd68f8ae8', 347, 140),
    'reserve': ('conservation_reserve', '5f49300dffabd63352ce94b3ce71b69c1c9ad404a5862c80babb892ce833596b', 306, 140),
    'preserve': ('game_preserve', 'e856a5584bf4d53d659d508ea533cc4c8ee756882de979f935f5b6d7ccd55aac', 15, 120),
    'ca-site': ('conservation_authority', '35713d94b505cee265ea920f69ee2a53bc8e463664a70163aad85208a514aada', 409, 90),
    'federal-site': ('federal_closure', 'f00729ecd7e964ae85c0d2e170f6e12ca27f37c7195de65b52818c2f618b4c37', 24, 90)
}


def origin(kind, name):
    if kind in ('municipality','upper'):
        return MUN
    if kind == 'fmz':
        return FMZ
    return OW + name + '.geojson'


def normal(name):
    return re.sub('[^a-z0-9]', '', unicodedata.normalize('NFKD', name).lower())


PARK = {
    'Johnston Harbour-Pine Tree Point': 'Johnston Hrb./Pine Tree Pt.',
    'Adam Creek Provincial Nature Reserve': 'Adam Creek',
    'Lake On The Mountain Provincial Picnic Grounds': 'Lake on the Mountain',
    'Kawartha Highlands Signature Site Park': 'Kawartha Highlands',
    'Chapleau-Nemegosenda Rivers': 'Chapleau-Nemegosenda River',
    'Mattagami River Beach and Aeolian Deposit': 'Mattagami River Beach & Aeolian Deposit',
    'Queen Elizabeth the Queen Mother Mnidoo Mnising': 'Queen Elizabeth The Queen Mother Mnidoo Mnissing',
}
RESERVE = {'La Verendyre/Ogidaki': 'La Verendrye/Ogidaki', 'Tembec Wetland Complex': 'Tembec Wetland'}
AGENCY = {
    'Halton Region Conservation Authority': 'Halton Conservation Authority',
    'Kawartha Region Conservation Authority': 'Kawartha Conservation Authority',
    'Otonabee Region Conservation Authority': 'Otonabee Conservation Authority',
    'Toronto and Region Conservation Authority, Town of Ajax': 'Toronto and Region Conservation Authority',
    'City of Toronto, Toronto and Region Conservation Authority': 'Toronto and Region Conservation Authority',
    'South Nation Conservation': 'South Nation Conservation Authority',
    'South Nation River Conservation Authority': 'South Nation Conservation Authority',
    'Cataraqui Region Conservation Authority (CRCA)': 'Cataraqui Region Conservation Authority',
    'Conservation Sudbury': 'Sudbury Conservation Authority',
}
FEDERAL = {'Rideau Migratory Bird Sanctuary': 'Rideau River Migratory Bird Sanctuary',
           'St. Joseph Island Migratory Bird Sanctuary': "St. Joseph's Island Migratory Bird Sanctuary"}


def canonical(kind, p):
    name = p.get('name','')
    replace = {}
    if kind == 'park':
        # Three additions retain their own polygons and share the park office.
        name = re.sub(r' \([^()]*CLASS\)', '', name).replace(' PROVINCIAL PARK ADDITION','').replace(' PROVINCIAL PARK','')
        replace = PARK
    if kind == 'reserve':
        name = name.removesuffix(' CONSERVATION RESERVE')
        replace = RESERVE
    if kind == 'ca-site':
        name = p['authority']
        replace = AGENCY
    if kind == 'federal-site':
        name = name.split(' - ')[0]
        replace = FEDERAL
    fixes = {normal(k):v for k,v in replace.items()}
    return normal(fixes.get(normal(name),name))


def match(kind, p, entries):
    group = {'federal-site':'federal','ca-site':'authority'}.get(kind,kind)
    key = canonical(kind, p)
    candidates = [a for a in entries if a['kind']==group]
    if kind in ('municipality','upper'):
        candidates = [a for a in candidates if a['research']['tier'].lower().split()[0]==p['tier']]
        results = [a for a in candidates if normal(re.sub(r'^(.+), ([^,]+ of)$',r'\2 \1',a['name']))==key]
        if not results:
            results = [a for a in candidates if normal(re.sub(r', [^,]+ of$','',a['name']))==normal(p['shortName'])]
    else:
        results = [a for a in candidates if normal(a['name'].removesuffix(' Provincial Park').removesuffix(' Conservation Reserve'))==key]
    if len(results)!=1:
        raise ValueError(f'Check {group} match for {key} ({len(results)} records)')
    return results[0]


def convert(folder, out, kind, entries):
    name, digest, count, margin = FILES[kind]
    body = (folder/(name+'.geojson')).read_bytes().rstrip(b'\r\n')
    if sha256(body).hexdigest()!=digest:
        raise ValueError('Unexpected source bytes for '+name)
    obj = json.loads(body)
    if obj.get('type')!='FeatureCollection':
        raise ValueError('Expected a FeatureCollection')
    via = origin(kind,name)
    credit = FED_CREDIT if kind.endswith('-site') else CREDIT
    url = CANADA if kind.endswith('-site') else SOURCES[kind]
    refs, converted = {}, []
    for f in obj['features']:
        p = f['properties']
        if kind in ('municipality','upper') and (p['tier']=='upper')!=(kind=='upper'):
            continue
        key = str(p.get('id',p.get('zone')))
        if kind in ('fmz','wmu'):
            display = str(p['zone'] if kind=='fmz' else p['wmu_id'])
        else:
            authority = match(kind,p,entries)
            ref = kind+':'+key
            if ref in refs:
                raise ValueError('Duplicate '+ref)
            refs[ref] = authority['id']
            display = p['name'] if kind.endswith('-site') else authority['name']
        converted.append({'properties':{'OBJECTID':key,'NAME':display},'geometry':f['geometry']})
    if len(converted)!=count:
        raise ValueError(f'Check {kind} feature count')
    if kind in ('park','reserve','preserve','municipality','upper'):
        expected = {a['id'] for a in entries if a['kind']==kind}
        if expected != set(refs.values()):
            raise ValueError(f'Check {kind} directory coverage')
    provenance = dict(via=via,url=url,credit=credit,marginMetres=margin,planning=True)
    return build(kind, converted, 'NAME', refs, out, digest, provenance=provenance)


def fishing_access(folder, out):
    raw = (folder/'fishing_access.geojson').read_bytes()
    if sha256(raw).hexdigest() != '3be2ef4eaa1127743497df1d98de946b4a39ac34d639c73fe0caebe50c44c319':
        raise ValueError('Review the fishing access edition and display flags before replacing this extract')
    points = []
    kinds={'boat_launch':'Boat launch','enhanced_shoreline':'Dock or pier','shoreline':'Shore access'}
    for item in json.loads(raw)['features']:
        p = item['properties']
        point = item['geometry']['coordinates']
        if item['geometry']['type']!='Point' or len(point)!=2 or not (-96<=point[0]<=-74 and 41<=point[1]<=57):
            raise ValueError('Unusable access point')
        # Free-text notes, third-party links and private operator details stay out of the guide.
        record = {k:p[k] for k in ('id','name','owner','fee','surface','accessible','parking','verified') if k in p}
        points.append(dict(record,point=point,kind=kinds[p['kind']]))
    write(out/'access.json',{'via':OW+'fishing_access.geojson','sites':points})


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    parser.add_argument('--out',type=Path,default=DEFAULT_DATA)
    args=parser.parse_args()
    entries = json.loads((args.out/'authorities.json').read_text(encoding='utf8'))
    index = args.out/'atlas.json'
    existing = json.loads(index.read_text(encoding='utf8')) if index.exists() else {'schema':1,'layers':[]}
    selected = {row['kind']:row for row in existing['layers']}
    for kind in FILES:
        selected[kind] = convert(args.folder,args.out,kind,entries)
    fishing_access(args.folder,args.out)
    write(index,{'schema':1,'layers':[selected[k] for k in sorted(selected)]})


if __name__=='__main__':
    main()
