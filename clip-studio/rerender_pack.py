"""Re-render a saved quiz pack's clips with the current filters, keeping everything else.

Each episode's questions, options, answers and details stay as they are in
pack.json; only media/<episode>-redacted.mp4 and -original.mp4 are rendered
again, from the range, answer range, crop, filter, caption setting, resolution and masks
that studio.json stored when the episode was saved.

The pack does not keep the source video, so give it again: the YouTube URL or
the video file the episodes were cut from. With several sources, each episode
uses the source whose title matches the title it was saved with. An answer video that
was cut from another file needs that file as a source too.

    python clip-studio/rerender_pack.py top-5-football-goals --source https://www.youtube.com/watch?v=Fk1YTBFFftM
    python clip-studio/rerender_pack.py my-pack --source C:/clips/final.mp4 --episodes goal-one goal-two

Clip Studio must be running (scripts/clip.ps1 start or scripts/clip.sh start).
"""
import argparse
import json
import mimetypes
import sys
import time
import uuid
from pathlib import Path
from urllib import error, parse, request

RENDER_KEYS = ('crop', 'filter', 'hideCaptions', 'resolution')


class ServiceError(RuntimeError):
    pass


def call(service, path, body=None, files=None, timeout=3600):
    """GET (no body) or POST JSON/multipart to the service; returns the decoded JSON."""
    headers, data = {}, None
    if files is not None:
        boundary = uuid.uuid4().hex
        parts = []
        for name, file in files.items():
            file = Path(file)
            kind = mimetypes.guess_type(file.name)[0] or 'application/octet-stream'
            parts += [f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{file.name}"\r\n'
                      f'Content-Type: {kind}\r\n\r\n'.encode(), file.read_bytes(), b'\r\n']
        parts.append(f'--{boundary}--\r\n'.encode())
        data = b''.join(parts)
        headers['Content-Type'] = f'multipart/form-data; boundary={boundary}'
    elif body is not None:
        data = json.dumps(body).encode()
        headers['Content-Type'] = 'application/json'
    req = request.Request(service.rstrip('/') + path, data=data, headers=headers, method='POST' if data else 'GET')
    try:
        with request.urlopen(req, timeout=timeout) as response:
            return json.loads(response.read() or b'{}')
    except error.HTTPError as e:
        try:
            message = json.loads(e.read()).get('error')
        except Exception:
            message = None
        raise ServiceError(message or f'HTTP {e.code} from {path}') from None
    except error.URLError as e:
        raise ServiceError(f'Clip Studio is not reachable at {service} ({e.reason}). Start it first.') from None


def import_source(service, source):
    """Imports a YouTube URL or a local video file into the service; returns its {id, title, ...}."""
    if parse.urlparse(source).scheme in ('http', 'https'):
        # The person running this script is re-rendering their own pack from the video they cut it from.
        return call(service, '/import', {'url': source, 'authorized': True})
    path = Path(source).expanduser()
    if not path.is_file():
        raise ServiceError(f'No such video file: {path}')
    return call(service, '/import', files={'file': path})


def plan(pack, studio, sources, only=None):
    """[(episode, settings, source)] for the episodes to re-render; raises if one can't be matched."""
    settings = (studio or {}).get('episodes') or {}
    out, missing = [], []
    for episode in pack.get('episodes') or []:
        ep_id = episode.get('id')
        if only and ep_id not in only:
            continue
        saved = settings.get(ep_id)
        if not saved:
            missing.append(f'{ep_id}: no saved render settings (it was saved before Clip Studio kept them)')
            continue
        answer_file = (saved.get('answer') or {}).get('file')
        if answer_file and not any(s['title'] == answer_file for s in sources):
            missing.append(f'{ep_id}: its answer video is the file "{answer_file}"; give it with another --source')
            continue
        if len(sources) == 1:
            source = sources[0]
        else:
            source = next((s for s in sources if s['title'] == saved.get('sourceTitle')), None)
            if source is None:
                missing.append(f'{ep_id}: none of the sources is titled "{saved.get("sourceTitle")}"')
                continue
        out.append((episode, saved, source))
    if only:
        unknown = set(only) - {e.get('id') for e in pack.get('episodes') or []}
        missing += [f'{ep_id}: not in the pack' for ep_id in sorted(unknown)]
    if missing:
        raise ServiceError('Cannot re-render:\n  ' + '\n  '.join(missing))
    return out


def body(pack, episode, saved, source, sources=()):
    """The /quiz/studio/episodes request that saves `episode` again with its stored settings."""
    meta = {'id': pack['id'], 'title': pack.get('title') or pack['id']}
    if pack.get('description'):
        meta['description'] = pack['description']
    render = {'id': source['id'], 'start': saved['start'], 'end': saved['end']}
    render.update({k: saved[k] for k in RENDER_KEYS if saved.get(k) is not None})
    # Without this a chosen answer video would turn back into the clip with its padding.
    answer = {'answer': dict(saved['answer'])} if saved.get('answer') else {}
    if answer and answer['answer'].get('file'):
        answer['answer']['source'] = next(s['id'] for s in sources if s['title'] == answer['answer']['file'])
    return {'pack': meta, 'episode': {k: v for k, v in episode.items() if k != 'media'}, 'render': render,
            'masks': saved.get('masks') or [], 'originalPadding': saved.get('originalPadding', 2), **answer,
            'sourceTitle': saved.get('sourceTitle') or source.get('title') or ''}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('pack', help='pack id (its folder name under quiz-packs)')
    parser.add_argument('--source', action='append', required=True,
                        help='YouTube URL or video file the episodes were cut from (repeat for several)')
    parser.add_argument('--episodes', nargs='+', help='only these episode ids')
    parser.add_argument('--service', default='http://127.0.0.1:8765', help='Clip Studio address')
    args = parser.parse_args(argv)
    try:
        health = call(args.service, '/health', timeout=10)
        print(f'Clip Studio service {health.get("service")} at {args.service}')
        data = call(args.service, f'/quiz/studio/packs/{parse.quote(args.pack)}', timeout=30)
        pack, studio = data['pack'], data.get('studio')
        print(f'Pack "{pack.get("title") or args.pack}": {len(pack.get("episodes") or [])} episode(s)')
        sources = []
        for source in args.source:
            print(f'Importing {source} ...', flush=True)
            imported = import_source(args.service, source)
            print(f'  "{imported.get("title")}", {imported.get("duration", 0):.1f} s')
            sources.append(imported)
        work = plan(pack, studio, sources, args.episodes)
        for saved_title in {s.get('sourceTitle') for _, s, _ in work if s.get('sourceTitle')}:
            if len(sources) == 1 and saved_title != sources[0].get('title'):
                print(f'Note: episodes were saved from "{saved_title}"; using "{sources[0].get("title")}" for them.')
        for n, (episode, saved, source) in enumerate(work, 1):
            started = time.monotonic()
            print(f'[{n}/{len(work)}] {episode["id"]}: {saved["start"]:.2f}-{saved["end"]:.2f} s ...', end=' ', flush=True)
            call(args.service, '/quiz/studio/episodes', body(pack, episode, saved, source, sources))
            print(f'done in {time.monotonic() - started:.0f} s')
        print(f'Re-rendered {len(work)} episode(s). Questions, options and answers are unchanged.')
        return 0
    except ServiceError as e:
        print(f'Error: {e}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
