"""Player and team catalog for wrong-option suggestions.

The seed catalog ships in quiz-arena/data/entities.json. Lookups on Wikidata add
entities to a local cache next to the packs (quiz-packs/entities-cache.json), so
each name is fetched once and the panel keeps working offline afterwards. Wikidata
only supplies wrong-option candidates: correct answers always come from facts the
designer verified.
"""
from pathlib import Path
import json, os, re, threading, time, unicodedata, urllib.error, urllib.parse, urllib.request

QUIZ_DIR = Path(__file__).resolve().parent.parent / 'quiz-arena'
SEED = QUIZ_DIR / 'data' / 'entities.json'
RULES = QUIZ_DIR / 'rules' / 'distractors.json'
API = 'https://www.wikidata.org/w/api.php'
SPARQL = 'https://query.wikidata.org/sparql'
# Wikimedia asks automated clients for a descriptive User-Agent. It names the tool only.
USER_AGENT = 'ClipStudio/0.8 (local football quiz authoring tool)'
FOOTBALLER = 'Q937857'
CLUB = 'Q476028'
# "national association football team", and the newer men's-team class Wikidata now uses.
NATIONAL_TEAMS = {'Q6979593', 'Q135408445'}
# Youth, reserve and B sides would make poor wrong options and distort a career span.
NOT_SENIOR = re.compile(r'under-?\d+|\bu-?\d{2}\b|youth|reserves?|academy|\bII\b|\bB\b|Atl[eè]tic|Castilla|Juvenil|olympic', re.I)
CONFEDERATIONS = ('UEFA', 'CONMEBOL', 'CONCACAF', 'CAF', 'AFC', 'OFC')
cache_lock = threading.Lock()


class LookupError_(Exception):
    """A lookup that cannot succeed (not found, not a footballer). Maps to 404."""


class Unreachable(Exception):
    """Wikidata could not be reached. Maps to 502 so the panel can say so plainly."""


def packs_dir():
    return Path(os.environ.get('QUIZ_PACKS_DIR') or QUIZ_DIR.parent / 'quiz-packs')


def cache_path():
    return packs_dir() / 'entities-cache.json'


def fold(s):
    s = unicodedata.normalize('NFKD', str(s)).encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z0-9]+', ' ', s).strip()


def slug(s):
    return fold(s).replace(' ', '-')


def read_json(path, default):
    try:
        return json.loads(Path(path).read_text(encoding='utf-8'))
    except FileNotFoundError:
        return default


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    tmp.replace(path)


def cached():
    return read_json(cache_path(), {'entities': []}).get('entities', [])


def entities():
    """Seed first, then the cache; the browser engine lets later entries win on the same id."""
    return read_json(SEED, {'entities': []})['entities'] + cached()


def rules():
    local = packs_dir() / 'distractors.json'
    if local.is_file():
        return read_json(local, {}), 'local'
    return read_json(RULES, {}), 'repo'


def find(name, kind=None):
    key = fold(name)
    for e in reversed(entities()):
        if (kind is None or e['type'] == kind) and key in {fold(n) for n in [e['name'], *e.get('aliases', [])]}:
            return e
    return None


def remember(new):
    """Adds or replaces entities in the cache by id. Returns how many were new."""
    new = list({e['id']: e for e in new}.values())
    with cache_lock:
        data = read_json(cache_path(), {'format': 'football-quiz/entities', 'formatVersion': 1, 'entities': []})
        by_id = {e['id']: e for e in data['entities']}
        added = sum(1 for e in new if e['id'] not in by_id)
        for e in new:
            by_id[e['id']] = e
        data['entities'] = sorted(by_id.values(), key=lambda e: (e['type'], fold(e['name'])))
        write_json(cache_path(), data)
    return added


# ---------- Wikidata ----------

def http_json(url, timeout=15, tries=3):
    req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT, 'Accept': 'application/json'})
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode('utf-8'))
        except urllib.error.HTTPError as e:
            if e.code == 429 and attempt < tries - 1:
                # Wikidata asks clients to slow down; wait as told, but never long.
                time.sleep(min(5.0, float(e.headers.get('Retry-After') or 2 ** attempt)))
                continue
            if e.code == 429:
                raise Unreachable('Wikidata is limiting requests right now. Wait a minute, then try again.') from e
            raise Unreachable(f'Wikidata returned an error ({e.code}). Type the options yourself, or try again later.') from e
        except (OSError, ValueError) as e:
            raise Unreachable(f'Wikidata could not be reached ({e.__class__.__name__}). Type the options yourself, or try again when online.') from e


class Wikidata:
    def __init__(self, get=None):
        self.get = get or (lambda url, timeout=15: http_json(url, timeout))

    def api(self, **params):
        d = self.get(API + '?' + urllib.parse.urlencode({**params, 'format': 'json'}))
        if 'error' in d:
            # The API reports throttling and bad requests in the body with status 200.
            raise Unreachable(f"Wikidata refused the request ({d['error'].get('code', 'error')}). Wait a minute, then try again.")
        return d

    def search(self, name):
        """Item ids for a name, football-looking descriptions first, so only one or two items need fetching."""
        hits = self.api(action='wbsearchentities', search=name, language='en', type='item', limit=7).get('search', [])
        football = [h['id'] for h in hits if re.search(r'football|soccer', h.get('description', ''), re.I)]
        return football + [h['id'] for h in hits if h['id'] not in football]

    def entities(self, ids, props='labels|aliases|claims|sitelinks'):
        out = {}
        for i in range(0, len(ids), 50):
            out.update(self.api(action='wbgetentities', ids='|'.join(ids[i:i + 50]), props=props, languages='en').get('entities', {}))
        return out

    def labels(self, ids):
        ids = sorted(set(ids))
        return {k: label_of(v) for k, v in self.entities(ids, 'labels').items()} if ids else {}

    def lookup(self, name, kind):
        """Finds a player or team by name and returns it as a catalog entity."""
        ids = self.search(name)
        if not ids:
            raise LookupError_(f'Wikidata has no match for "{name}".')
        found = self.entities(ids[:2])
        for qid in ids[:2]:
            e = found.get(qid) or {}
            k = entity_kind(e)
            if k and (kind is None or k == kind):
                return self.player(qid, e) if k == 'player' else self.team(qid, e)
        raise LookupError_(f'No footballer or football team named "{name}" on Wikidata.')

    def player(self, qid, e):
        claims = e.get('claims', {})
        stints = []
        for st in sorted(claims.get('P54', []), key=lambda c: year_of(c.get('qualifiers', {}).get('P580')) or 0):
            team = value_id(st)
            if not team:
                continue
            q = st.get('qualifiers', {})
            stints.append({'wikidata': team, 'from': year_of(q.get('P580')), 'to': year_of(q.get('P582'))})
        nation = [value_id(c) for c in claims.get('P1532', []) or claims.get('P27', [])]
        positions = [value_id(c) for c in claims.get('P413', [])]
        names = self.labels([s['wikidata'] for s in stints] + [n for n in nation if n] + [p for p in positions if p])
        stints = [s for s in stints if names.get(s['wikidata']) and not NOT_SENIOR.search(names[s['wikidata']])]
        teams = [{k: v for k, v in {'name': short_team(names[s['wikidata']]), 'from': s['from'], 'to': s['to'], 'wikidata': s['wikidata']}.items() if v is not None}
                 for s in stints]
        starts = [s['from'] for s in stints if s['from']]
        ends = [s['to'] for s in stints if s['to']]
        open_ended = any(s['from'] and not s['to'] for s in stints)
        return clean({
            'id': 'player:' + slug(label_of(e)), 'type': 'player', 'name': label_of(e), 'aliases': aliases_of(e),
            'nationality': next((names[n] for n in nation if n in names), None),
            'position': position_code([names.get(p, '') for p in positions]),
            'born': year_of(claims.get('P569')),
            'active': [min(starts), None if open_ended or not ends else max(ends)] if starts else None,
            'teams': teams, 'fame': fame(len(e.get('sitelinks', {}))), 'wikidata': qid,
        })

    def team(self, qid, e):
        claims = e.get('claims', {})
        national = is_national(e)
        country = [value_id(c) for c in claims.get('P17', [])]
        members = [value_id(c) for c in claims.get('P463', [])]
        names = self.labels([c for c in country + members if c])
        confed = next((c for m in members for c in CONFEDERATIONS if c in names.get(m, '')), None)
        name = short_team(label_of(e))
        return clean({
            'id': 'team:' + slug(name), 'type': 'team', 'name': name,
            'aliases': [a for a in [label_of(e), *aliases_of(e)] if a != name],
            'kind': 'national' if national else 'club',
            'country': name if national else next((names[c] for c in country if c in names), None),
            'confederation': confed if national else None,
            'fame': fame(len(e.get('sitelinks', {}))), 'wikidata': qid,
        })

    def teammates(self, player, limit=40):
        """Players who were at the same clubs at the same time: good wrong options."""
        out = {}
        for stint in [s for s in player.get('teams', []) if isinstance(s, dict) and s.get('wikidata')][:6]:
            lo, hi = stint.get('from') or 1850, stint.get('to') or 2100
            query = SPARQL_TEAMMATES % {'team': stint['wikidata'], 'lo': lo, 'hi': hi, 'limit': limit}
            rows = self.get(SPARQL + '?' + urllib.parse.urlencode({'query': query, 'format': 'json'}), timeout=40)
            for b in rows.get('results', {}).get('bindings', []):
                qid = b['p']['value'].rsplit('/', 1)[-1]
                name = b.get('pLabel', {}).get('value', '')
                if not name or name == qid or qid == player.get('wikidata'):
                    continue
                v = lambda k: b.get(k, {}).get('value')
                found = clean({
                    'id': 'player:' + slug(name), 'type': 'player', 'name': name,
                    'nationality': v('nation'), 'position': position_code((v('positions') or '').split('|')),
                    'born': int(v('born')[:4]) if v('born') else None,
                    'active': [int(v('from')[:4]), int(v('to')[:4]) if v('to') else None] if v('from') else None,
                    'teams': [clean({'name': stint['name'], 'from': int(v('from')[:4]) if v('from') else None, 'to': int(v('to')[:4]) if v('to') else None, 'wikidata': stint['wikidata']})],
                    'fame': fame(int(v('links') or 0)), 'wikidata': qid, 'partial': True,
                })
                if found['id'] in out:
                    # Seen at another club: keep one entry with both stints and the widest career span.
                    old = out[found['id']]
                    old['teams'] = old.get('teams', []) + found.get('teams', [])
                    if 'active' in found and 'active' in old:
                        ends = [old['active'][1], found['active'][1]]
                        old['active'] = [min(old['active'][0], found['active'][0]), None if None in ends else max(ends)]
                else:
                    out[found['id']] = found
        return list(out.values())


SPARQL_TEAMMATES = '''
SELECT ?p ?pLabel ?nation ?born ?from ?to ?links (GROUP_CONCAT(DISTINCT ?posLabel; separator="|") AS ?positions) WHERE {
  ?p p:P54 ?st . ?st ps:P54 wd:%(team)s .
  OPTIONAL { ?st pq:P580 ?from } OPTIONAL { ?st pq:P582 ?to }
  FILTER(!BOUND(?from) || YEAR(?from) <= %(hi)d) FILTER(!BOUND(?to) || YEAR(?to) >= %(lo)d)
  ?p wdt:P106 wd:Q937857 ; wikibase:sitelinks ?links .
  OPTIONAL { ?p wdt:P1532 ?n . ?n rdfs:label ?nation FILTER(LANG(?nation) = "en") }
  OPTIONAL { ?p wdt:P569 ?born }
  OPTIONAL { ?p wdt:P413 ?pos . ?pos rdfs:label ?posLabel FILTER(LANG(?posLabel) = "en") }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} GROUP BY ?p ?pLabel ?nation ?born ?from ?to ?links ORDER BY DESC(?links) LIMIT %(limit)d
'''


def clean(d):
    return {k: v for k, v in d.items() if v not in (None, [], '')}


def label_of(e):
    return (e.get('labels', {}).get('en') or {}).get('value', '')


def aliases_of(e):
    return [a['value'] for a in e.get('aliases', {}).get('en', [])][:6]


def value_id(claim):
    v = claim.get('mainsnak', claim).get('datavalue', {}).get('value')
    return v.get('id') if isinstance(v, dict) else None


def instance_ids(e):
    return {value_id(c) for c in e.get('claims', {}).get('P31', [])}


def entity_kind(e):
    claims = e.get('claims', {})
    if FOOTBALLER in {value_id(c) for c in claims.get('P106', [])}:
        return 'player'
    if CLUB in instance_ids(e) or is_national(e):
        return 'team'
    return None


def is_national(e):
    label = label_of(e)
    return bool(instance_ids(e) & NATIONAL_TEAMS) or (bool(re.search(r'national (?:association )?football team$', label)) and not NOT_SENIOR.search(label) and 'women' not in label.lower())


def year_of(claims):
    for c in claims or []:
        v = c.get('mainsnak', c).get('datavalue', {}).get('value')
        if isinstance(v, dict) and re.match(r'^[+-]\d{4}', v.get('time', '')):
            return int(v['time'][1:5])
    return None


CLUB_AFFIX = re.compile(r'^(?:A\.?F\.?C\.?|F\.?C\.?|S\.?S\.?C\.?|A\.?S\.?|S\.?L\.?|R\.?C\.?D\.?)\s+|\s+(?:A\.?F\.?C\.?|F\.?C\.?|C\.?F\.?|S\.?C\.?|C\.?D\.?)$')


def short_team(label):
    """Common names: "Netherlands national association football team" is "Netherlands", "Arsenal F.C." is "Arsenal"."""
    name = re.sub(r"\s+(?:men's\s+)?national\s+(?:association\s+)?football\s+team$", '', label, flags=re.I).strip()
    for _ in range(2):
        name = CLUB_AFFIX.sub('', name).strip()
    return name or label


def position_code(labels):
    text = ' '.join(labels).lower()
    for code, words in (('GK', ('goalkeeper',)), ('FW', ('forward', 'striker', 'winger')), ('MF', ('midfielder',)), ('DF', ('defender', 'back', 'sweeper'))):
        if any(w in text for w in words):
            return code
    return None


def fame(sitelinks):
    # Calibrated on live counts: Bergkamp has 77 language editions, most squad players under 20.
    return 5 if sitelinks >= 70 else 4 if sitelinks >= 40 else 3 if sitelinks >= 20 else 2 if sitelinks >= 8 else 1
