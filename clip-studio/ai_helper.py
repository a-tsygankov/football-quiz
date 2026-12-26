"""AI helper for quiz authoring: suggests facts and wording from frames and the title.

Runs in the local service so the credential never reaches the browser. Two providers:
- gemini (the default): Google's Gemini API with GEMINI_API_KEY.
- claude: Anthropic's API with the standard credential chain (`ant auth login`, or ANTHROPIC_API_KEY).
Settings come from the environment or from the git-ignored clip-studio/ai.local.env
(AI_PROVIDER, GEMINI_API_KEY, GEMINI_MODEL); the environment wins.
Everything it returns is a suggestion. Facts come back unverified, and wrong options
may only be picked from the candidate pool the engine supplied, never invented.
"""
import base64, json, os, re, time, unicodedata, urllib.error, urllib.request
from pathlib import Path

import cv2

MODEL = 'claude-opus-5-5'
GEMINI_MODEL = 'gemini-3.8-flash'
GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent'
PROVIDERS = {'gemini': 'Gemini', 'claude': 'Claude'}
CONFIG_FILE = Path(__file__).resolve().parent / 'ai.local.env'
GEMINI_KEY = ('Add your Gemini API key to clip-studio/ai.local.env as GEMINI_API_KEY=... (copy ai.example.env; '
              'get a key at https://aistudio.google.com/apikey), then restart the service.')
SPEC_FILE = Path(__file__).resolve().parent.parent / 'quiz-arena' / 'rules' / 'ai-helper.json'
SPEC = json.loads(SPEC_FILE.read_text(encoding='utf-8'))
FACT_KINDS = SPEC['factKinds']
EVENT_TYPES = SPEC['eventTypes']
SIGN_IN = 'Sign in for the AI helper: run "ant auth login" (or set ANTHROPIC_API_KEY), then restart the service.'
# Kinds whose wrong options are people or teams from the catalog; the others are values (years, scores, names of things).
PERSON_KINDS = {'scorer', 'assister', 'goalkeeper', 'shooter', 'player'}
TEAM_KINDS = {'home-team', 'away-team', 'winner'}
MAX_OPTIONS = 5


def expand(node):
    """Inlines the spec's $refs, so both providers get a plain schema."""
    if isinstance(node, list):
        return [expand(n) for n in node]
    if not isinstance(node, dict):
        return node
    ref = node.get('$ref')
    if ref == '#/$defs/kind':
        return {'type': 'string', 'enum': FACT_KINDS}
    if ref and ref.startswith('#/$defs/'):
        return expand(SPEC['defs'][ref[len('#/$defs/'):]])
    return {k: expand(v) for k, v in node.items()}


SCHEMA = expand(SPEC['suggest']['schema'])
OPTIONS_SCHEMA = expand(SPEC['options']['schema'])
SYSTEM = '\n'.join(SPEC['suggest']['system'] + [''] + SPEC['optionGuide'])
OPTIONS_SYSTEM = '\n'.join(SPEC['options']['system'] + [''] + SPEC['optionGuide'])


def frames(path, start, end, count=4, width=768):
    """JPEG frames spread over the episode, scaled down to keep the request small."""
    cap = cv2.VideoCapture(str(path))
    out = []
    try:
        fps = cap.get(cv2.CAP_PROP_FPS) or 25
        for i in range(count):
            t = start + (end - start) * (i + 0.5) / count
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(t * fps))
            ok, frame = cap.read()
            if not ok:
                continue
            h, w = frame.shape[:2]
            if w > width:
                frame = cv2.resize(frame, (width, int(h * width / w)), interpolation=cv2.INTER_AREA)
            ok, buf = cv2.imencode('.jpg', frame, [cv2.IMWRITE_JPEG_QUALITY, 80])
            if ok:
                out.append((round(t, 2), base64.standard_b64encode(buf.tobytes()).decode('ascii')))
    finally:
        cap.release()
    return out



def pool_of(value):
    """A candidate pool: {"open": bool, "candidates": [{"label", "about"}]}. A bare list of names is a closed pool."""
    if isinstance(value, list):
        value = {'open': False, 'candidates': value}
    if not isinstance(value, dict):
        return {'open': False, 'candidates': []}
    out = []
    for c in (value.get('candidates') or [])[:20]:
        if isinstance(c, str):
            c = {'label': c}
        label = str((c or {}).get('label', '')).strip()[:80]
        if label:
            out.append({'label': label, 'about': str(c.get('about', '')).strip()[:200]})
    return {'open': bool(value.get('open')), 'candidates': out}


def pool_lines(kind, pool, current=()):
    mode = 'open: pick from these or write your own' if pool['open'] else 'closed: copy labels from this list only'
    head = f"- {kind} ({mode})" + (f"; already chosen: {', '.join(current)}" if current else '')
    return [head] + [f"    {c['label']}" + (f" ({c['about']})" if c['about'] else '') for c in pool['candidates']]


def context_lines(d):
    """Facts and every question with its options: what players see together, and what the AI must not contradict."""
    known = [f"- {f['kind']}: {f['value']}" for f in d.get('facts', []) if str(f.get('value', '')).strip()]
    questions = []
    for q in d.get('questions', []):
        options = [str(o).strip() for o in q.get('options') or [] if str(o).strip()]
        questions.append(f"- {q['kind']}: {q.get('prompt', '')}" + (f" Options now: {' | '.join(options)}" if options else ''))
    return [
        f"Source video title: {d.get('sourceTitle') or '(none)'}",
        f"Event type: {d.get('eventType', 'goal')}" + (" (the form's default, not chosen by the designer)" if d.get('eventChosen') is False else ''),
        *([f"Intro players see: {d['intro']}"] if str(d.get('intro') or '').strip() else []),
        'Facts the designer entered (correct answers):', *(known or ['- none']),
        'Questions players see together:', *(questions or ['- none yet']),
    ]


def build_prompt(d, shots):
    pools = []
    for k, v in (d.get('pools') or {}).items():
        pool = pool_of(v)
        if pool['candidates'] or pool['open']:
            pools += pool_lines(k, pool)
    text = '\n'.join([
        *context_lines(d)[:2],
        f"Episode: {d.get('start', 0):.1f}s to {d.get('end', 0):.1f}s of the source; frames at " + ', '.join(f'{t}s' for t, _ in shots),
        *context_lines(d)[2:],
        'Wrong options:', *(pools or ['- none']),
    ])
    content = [{'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/jpeg', 'data': data}} for _, data in shots]
    return content + [{'type': 'text', 'text': text}]


def options_prompt(d):
    kind = d['kind']
    pool = pool_of(d.get('pool'))
    keep = [str(x).strip() for x in d.get('keep') or [] if str(x).strip()]
    count = max(1, min(3, int(d.get('count') or 3)))
    text = '\n'.join([
        *context_lines(d),
        f"Work on the {kind} question. The correct answer is: {fact_value(d, kind)}",
        f"Suggest at least {count} wrong option{'s' if count > 1 else ''}." + (f" The designer keeps: {', '.join(keep)}." if keep else ''),
        'Candidates:', *pool_lines(kind, pool),
    ])
    return [{'type': 'text', 'text': text}]


def fact_value(d, kind):
    return next((str(f.get('value', '')).strip() for f in d.get('facts', []) if f.get('kind') == kind), '')


def settings():
    """AI_PROVIDER, GEMINI_API_KEY and GEMINI_MODEL from ai.local.env, overridden by the environment."""
    values = {}
    path = Path(os.environ.get('AI_CONFIG_FILE') or CONFIG_FILE)
    try:
        for line in path.read_text(encoding='utf-8-sig').splitlines():
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                k, v = line.split('=', 1)
                values[k.strip()] = v.strip().strip('"').strip("'")
    except OSError:
        pass
    for k in ('AI_PROVIDER', 'GEMINI_API_KEY', 'GEMINI_MODEL', 'GOOGLE_API_KEY'):
        if os.environ.get(k):
            values[k] = os.environ[k]
    provider = (values.get('AI_PROVIDER') or 'gemini').lower()
    if provider not in PROVIDERS:
        provider = 'gemini'
    return {'provider': provider, 'gemini_key': values.get('GEMINI_API_KEY') or values.get('GOOGLE_API_KEY') or '',
            'gemini_model': values.get('GEMINI_MODEL') or GEMINI_MODEL}


def client():
    try:
        import anthropic
    except ImportError as e:
        raise Unavailable('The AI helper needs the anthropic package: pip install -r requirements.txt') from e
    try:
        return anthropic.Anthropic(max_retries=2, timeout=180)
    except anthropic.AnthropicError as e:
        raise Unavailable(SIGN_IN) from e


class Unavailable(Exception):
    """No SDK or no credentials. Maps to 503: the designer must act, a retry will not help."""


class Failed(Exception):
    """The request failed or was declined. Maps to 502: a retry may help."""


def suggest(d, shots, make_client=None, post=None):
    """Facts, wording and wrong options for one episode, from frames and the title. Returns (suggestions, model)."""
    raw, model = ask(SYSTEM, build_prompt(d, shots), SCHEMA, make_client, post)
    return sanitize(raw, d), model


def suggest_options(d, make_client=None, post=None):
    """Wrong options for one question, from the facts and the other questions (no frames). Returns (result, model)."""
    if d.get('kind') not in FACT_KINDS:
        raise ValueError('Unknown question kind')
    if not fact_value(d, d['kind']):
        raise ValueError('Fill in the fact for this question first')
    raw, model = ask(OPTIONS_SYSTEM, options_prompt(d), OPTIONS_SCHEMA, make_client, post)
    return sanitize_options(raw, d), model


def ask(system, content, schema, make_client=None, post=None):
    """Sends one request to the configured provider and returns (parsed JSON, model)."""
    cfg = settings()
    if cfg['provider'] == 'gemini':
        return gemini_ask(system, content, schema, cfg, post or gemini_post)
    return claude_ask(system, content, schema, make_client)


def gemini_parts(content):
    return [{'inlineData': {'mimeType': c['source']['media_type'], 'data': c['source']['data']}} if c['type'] == 'image' else {'text': c['text']}
            for c in content]


def gemini_body(d, shots, system=SYSTEM, schema=SCHEMA):
    return gemini_request(system, build_prompt(d, shots), schema)


def gemini_request(system, content, schema):
    return {
        'systemInstruction': {'parts': [{'text': system}]},
        'contents': [{'role': 'user', 'parts': gemini_parts(content)}],
        'generationConfig': {'responseMimeType': 'application/json', 'responseJsonSchema': schema, 'maxOutputTokens': 8192},
    }


def gemini_post(url, body, key):
    """POSTs JSON; returns (status, parsed body). The key goes in a header, never the URL."""
    req = urllib.request.Request(url, data=json.dumps(body).encode('utf-8'), method='POST',
                                 headers={'Content-Type': 'application/json', 'x-goog-api-key': key})
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return r.status, json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b'{}')
        except ValueError:
            return e.code, {}


def gemini_ask(system, content, schema, cfg, post):
    if not cfg['gemini_key']:
        raise Unavailable(GEMINI_KEY)
    model = cfg['gemini_model']
    try:
        status, r = post(GEMINI_URL.format(model=model), gemini_request(system, content, schema), cfg['gemini_key'])
    except (urllib.error.URLError, OSError) as e:
        raise Failed('Could not reach the Gemini API. Check the connection and try again.') from e
    message = str((r.get('error') or {}).get('message', ''))[:200]
    if status in (400, 401, 403) and ('API key' in message or 'API_KEY' in message or status != 400):
        raise Unavailable('Gemini refused the API key. Check GEMINI_API_KEY in clip-studio/ai.local.env, then restart the service.')
    if status == 404:
        raise Unavailable(f'Gemini has no model "{model}" for this key. Set GEMINI_MODEL in clip-studio/ai.local.env, then restart the service.')
    if status == 429:
        raise Failed('Gemini is rate limiting this key, or its quota is used up. Try again in a minute.')
    if status != 200:
        raise Failed(f'The Gemini API returned an error ({status}){": " + message if message else ""}. Try again.')
    if (r.get('promptFeedback') or {}).get('blockReason'):
        raise Failed('Gemini declined this request. Fill the facts in yourself.')
    candidate = (r.get('candidates') or [{}])[0]
    reason = candidate.get('finishReason', 'STOP')
    if reason == 'MAX_TOKENS':
        raise Failed('The suggestion was cut off. Try again.')
    if reason not in ('STOP', 'FINISH_REASON_UNSPECIFIED'):
        raise Failed('Gemini declined this request. Fill the facts in yourself.')
    text = ''.join(p.get('text', '') for p in (candidate.get('content') or {}).get('parts', []) if not p.get('thought'))
    try:
        raw = json.loads(text)
    except ValueError as e:
        raise Failed('The suggestion could not be read. Try again.') from e
    return raw, r.get('modelVersion') or model


def claude_ask(system, content, schema, make_client=None):
    import anthropic
    c = (make_client or client)()
    try:
        response = c.beta.messages.create(
            model=MODEL,
            max_tokens=8000,
            betas=['server-side-fallback-2026-07-01'],
            fallbacks='default',
            thinking={'type': 'adaptive'},
            output_config={'effort': 'medium', 'format': {'type': 'json_schema', 'schema': schema}},
            system=system,
            messages=[{'role': 'user', 'content': content}],
        )
    except anthropic.AuthenticationError as e:
        raise Unavailable(SIGN_IN) from e
    except anthropic.PermissionDeniedError as e:
        raise Unavailable('This Claude account cannot use the AI helper\'s model. Check the account in the Claude Console.') from e
    except anthropic.APIConnectionError as e:
        raise Failed('Could not reach the Claude API. Check the connection and try again.') from e
    except anthropic.RateLimitError as e:
        raise Failed('The Claude API is busy for this account. Try again in a minute.') from e
    except anthropic.APIStatusError as e:
        raise Failed(f'The Claude API returned an error ({e.status_code}). Try again.') from e
    except (anthropic.AnthropicError, TypeError) as e:
        # The SDK raises TypeError when it finds no credential at request time.
        raise Unavailable(SIGN_IN) from e
    if response.stop_reason == 'refusal':
        raise Failed('Claude declined this request. Fill the facts in yourself.')
    if response.stop_reason == 'max_tokens':
        raise Failed('The suggestion was cut off. Try again.')
    text = next((b.text for b in response.content if b.type == 'text'), '')
    try:
        raw = json.loads(text)
    except ValueError as e:
        raise Failed('The suggestion could not be read. Try again.') from e
    return raw, response.model


def fold(s):
    return ' '.join(''.join(ch for ch in unicodedata.normalize('NFKD', str(s)) if not unicodedata.combining(ch)).lower().replace('–', '-').split())


SCORE = re.compile(r'^(\d{1,2})\s*[-–]\s*(\d{1,2})$')


def open_value(kind, label, correct):
    """An option the AI wrote itself, in the correct answer's style, or None when it does not fit."""
    if not 1 < len(label) <= 60 or any(ch in label for ch in '<>{}[]|\n'):
        return None
    if kind == 'year':
        if not re.fullmatch(r'\d{4}', label) or not 1860 <= int(label) <= time.gmtime().tm_year:
            return None
        return label
    if kind == 'final-score':
        m = SCORE.match(label)
        if not m:
            return None
        sep = '–' if '–' in correct else '-'
        return f'{m[1]}{sep}{m[2]}'
    if kind == 'minute':
        return label if re.fullmatch(r"\d{1,3}(\+\d{1,2})?'?", label) and 0 < int(re.match(r'\d+', label)[0]) <= 130 else None
    if kind == 'teams':
        return label if re.search(r'\s(v|vs\.?|–|-)\s', label) else None
    return label


def clean_options(items, kind, pool, correct, taken, limit):
    """Keeps options that are in the pool, or valid values when the pool is open; never the answer or a repeat."""
    by_label = {fold(c['label']): c['label'] for c in pool['candidates']}
    seen = {fold(correct), *(fold(t) for t in taken)}
    out = []
    for item in items if isinstance(items, list) else []:
        if isinstance(item, str):
            item = {'label': item}
        key = fold(str((item or {}).get('label', '')).strip())
        if not key or key in seen:
            continue
        if key in by_label:
            label, in_pool = by_label[key], True
        elif pool['open']:
            label, in_pool = open_value(kind, ' '.join(str(item['label']).split()), correct), False
            if not label or fold(label) in seen:
                continue
        else:
            continue
        seen.add(fold(label))
        out.append({'label': label, 'why': str(item.get('why') or item.get('reason') or '').strip()[:200], 'inPool': in_pool})
        if len(out) >= limit:
            break
    return out


def sanitize(raw, d):
    """Keeps only what the panel may use: known kinds, pool-checked picks, no correct answers."""
    pools = {k: pool_of(v) for k, v in (d.get('pools') or {}).items()}
    facts = []
    for f in raw.get('facts', []):
        value = str(f.get('value', '')).strip()
        if f.get('kind') in FACT_KINDS and value:
            facts.append({'kind': f['kind'], 'value': value[:120], 'confidence': f.get('confidence', 'low'), 'evidence': str(f.get('evidence', ''))[:300]})
    picks = []
    for p in raw.get('picks', []):
        kind = p.get('kind')
        if kind not in pools or any(x['kind'] == kind for x in picks):
            continue
        # Older answers carried "labels" and one "reason".
        items = p.get('options') if 'options' in p else [{'label': l, 'why': p.get('reason', '')} for l in p.get('labels', [])]
        options = clean_options(items, kind, pools[kind], fact_value(d, kind), [], 3)
        if options:
            picks.append({'kind': kind, 'options': options, 'labels': [o['label'] for o in options]})
    asked = {q['kind'] for q in d.get('questions', [])}
    prompts = [{'kind': p['kind'], 'prompt': str(p['prompt']).strip()[:80]} for p in raw.get('prompts', []) if p.get('kind') in asked and str(p.get('prompt', '')).strip()]
    event = {'eventType': raw['eventType']} if raw.get('eventType') in EVENT_TYPES else {}
    return {**event, 'facts': facts, 'intro': str(raw.get('intro', '')).strip()[:160], 'reveal': str(raw.get('reveal', '')).strip()[:300],
            'prompts': prompts, 'picks': picks, 'notes': str(raw.get('notes', '')).strip()[:400]}


def sanitize_options(raw, d):
    kind = d['kind']
    keep = [str(x) for x in d.get('keep') or []]
    options = clean_options(raw.get('options', []), kind, pool_of(d.get('pool')), fact_value(d, kind), keep, MAX_OPTIONS)
    current = next((q.get('options') or [] for q in d.get('questions', []) if q.get('kind') == kind), [])
    wrong = {fold(o): str(o) for o in current if fold(o) != fold(fact_value(d, kind))}
    concerns = []
    for c in raw.get('concerns', []) if isinstance(raw.get('concerns'), list) else []:
        key = fold(str((c or {}).get('label', '')))
        if key in wrong and all(fold(x['label']) != key for x in concerns):
            concerns.append({'label': wrong[key], 'why': str(c.get('why', '')).strip()[:200]})
    return {'kind': kind, 'options': options, 'concerns': concerns}


def status():
    cfg = settings()
    out = {'provider': cfg['provider'], 'label': PROVIDERS[cfg['provider']]}
    if cfg['provider'] == 'gemini':
        if not cfg['gemini_key']:
            return {**out, 'available': False, 'reason': GEMINI_KEY}
        return {**out, 'available': True, 'model': cfg['gemini_model']}
    try:
        import anthropic  # noqa: F401
    except ImportError:
        return {**out, 'available': False, 'reason': 'The AI helper needs the anthropic package: pip install -r requirements.txt'}
    return {**out, 'available': True, 'model': MODEL}
