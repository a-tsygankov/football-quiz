"""AI helper for quiz authoring: suggests facts and wording from frames and the title.

Runs in the local service so the credential never reaches the browser. The client
uses the standard credential chain: `ant auth login`, or ANTHROPIC_API_KEY.
Everything it returns is a suggestion. Facts come back unverified, and wrong options
may only be picked from the candidate pool the engine supplied, never invented.
"""
import base64, json

import cv2

MODEL = 'claude-opus-5-5'
FACT_KINDS = ['scorer', 'assister', 'goalkeeper', 'shooter', 'player', 'home-team', 'away-team', 'teams', 'winner',
              'final-score', 'date', 'year', 'competition', 'stage', 'minute', 'venue']
SIGN_IN = 'Sign in for the AI helper: run "ant auth login" (or set ANTHROPIC_API_KEY), then restart the service.'

SCHEMA = {
    'type': 'object',
    'additionalProperties': False,
    'required': ['facts', 'intro', 'reveal', 'prompts', 'picks', 'notes'],
    'properties': {
        'facts': {'type': 'array', 'items': {
            'type': 'object', 'additionalProperties': False,
            'required': ['kind', 'value', 'confidence', 'evidence'],
            'properties': {
                'kind': {'type': 'string', 'enum': FACT_KINDS},
                'value': {'type': 'string'},
                'confidence': {'type': 'string', 'enum': ['low', 'medium', 'high']},
                'evidence': {'type': 'string'},
            }}},
        'intro': {'type': 'string'},
        'reveal': {'type': 'string'},
        'prompts': {'type': 'array', 'items': {
            'type': 'object', 'additionalProperties': False, 'required': ['kind', 'prompt'],
            'properties': {'kind': {'type': 'string', 'enum': FACT_KINDS}, 'prompt': {'type': 'string'}}}},
        'picks': {'type': 'array', 'items': {
            'type': 'object', 'additionalProperties': False, 'required': ['kind', 'labels', 'reason'],
            'properties': {'kind': {'type': 'string', 'enum': FACT_KINDS}, 'labels': {'type': 'array', 'items': {'type': 'string'}}, 'reason': {'type': 'string'}}}},
        'notes': {'type': 'string'},
    },
}

SYSTEM = """You help a question designer write a football video quiz. Players watch a short clip with name captions hidden, then answer multiple-choice sub-questions (who scored, which teams, which year, and so on).

From the frames and the source video title, suggest:
- facts: only what the frames or the title actually support. Say what you saw or read in "evidence". Use "low" confidence for anything you infer from memory rather than see. Never fill a fact just to have one. The designer verifies every fact before saving.
- intro: one short line players see before the clip. It must not name or hint at any answer.
- reveal: one line for after players lock their answers: scorer, minute, match and competition, using only facts you suggested or were given.
- prompts: clearer wording for the listed questions, only where yours is better. Keep each under 60 characters.
- picks: for each question that has a candidate pool, choose up to three of the strongest wrong options from that pool, copied exactly. Never add names that are not in the pool, and never pick the correct answer.
- notes: one or two sentences on anything the designer should check, such as a caption still visible in a frame.

Write the facts in English, using common names (for example "Dennis Bergkamp", "Netherlands v Argentina", years as four digits, scores as "2-1")."""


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


def build_prompt(d, shots):
    known = [f"- {f['kind']}: {f['value']}" for f in d.get('facts', []) if str(f.get('value', '')).strip()]
    questions = [f"- {q['kind']}: {q.get('prompt', '')}" for q in d.get('questions', [])]
    pools = [f"- {k}: " + ' | '.join(v) for k, v in (d.get('pools') or {}).items() if v]
    text = '\n'.join([
        f"Source video title: {d.get('sourceTitle') or '(none)'}",
        f"Event type: {d.get('eventType', 'goal')}",
        f"Episode: {d.get('start', 0):.1f}s to {d.get('end', 0):.1f}s of the source; frames at " + ', '.join(f'{t}s' for t, _ in shots),
        'Facts the designer already entered:', *(known or ['- none']),
        'Questions:', *(questions or ['- none yet']),
        'Candidate pools for wrong options (pick only from these):', *(pools or ['- none']),
    ])
    content = [{'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/jpeg', 'data': data}} for _, data in shots]
    return content + [{'type': 'text', 'text': text}]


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


def suggest(d, shots, make_client=None):
    import anthropic
    c = (make_client or client)()
    try:
        response = c.beta.messages.create(
            model=MODEL,
            max_tokens=8000,
            betas=['server-side-fallback-2026-07-01'],
            fallbacks='default',
            thinking={'type': 'adaptive'},
            output_config={'effort': 'medium', 'format': {'type': 'json_schema', 'schema': SCHEMA}},
            system=SYSTEM,
            messages=[{'role': 'user', 'content': build_prompt(d, shots)}],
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
    return sanitize(raw, d), response.model


def sanitize(raw, d):
    """Keeps only what the panel may use: known kinds, pool-only picks, no correct answers."""
    correct = {f['kind']: str(f.get('value', '')).strip().lower() for f in d.get('facts', [])}
    pools = {k: {str(v).strip().lower(): str(v).strip() for v in vs} for k, vs in (d.get('pools') or {}).items()}
    facts = []
    for f in raw.get('facts', []):
        value = str(f.get('value', '')).strip()
        if f.get('kind') in FACT_KINDS and value:
            facts.append({'kind': f['kind'], 'value': value[:120], 'confidence': f.get('confidence', 'low'), 'evidence': str(f.get('evidence', ''))[:300]})
    picks = []
    for p in raw.get('picks', []):
        pool = pools.get(p.get('kind'), {})
        labels = []
        for label in p.get('labels', []):
            key = str(label).strip().lower()
            if key in pool and key != correct.get(p['kind']) and pool[key] not in labels:
                labels.append(pool[key])
        if labels:
            picks.append({'kind': p['kind'], 'labels': labels[:3], 'reason': str(p.get('reason', ''))[:300]})
    asked = {q['kind'] for q in d.get('questions', [])}
    prompts = [{'kind': p['kind'], 'prompt': str(p['prompt']).strip()[:80]} for p in raw.get('prompts', []) if p.get('kind') in asked and str(p.get('prompt', '')).strip()]
    return {'facts': facts, 'intro': str(raw.get('intro', '')).strip()[:160], 'reveal': str(raw.get('reveal', '')).strip()[:300],
            'prompts': prompts, 'picks': picks, 'notes': str(raw.get('notes', '')).strip()[:400]}


def status():
    try:
        import anthropic  # noqa: F401
    except ImportError:
        return {'available': False, 'reason': 'The AI helper needs the anthropic package: pip install -r requirements.txt'}
    return {'available': True, 'model': MODEL}
