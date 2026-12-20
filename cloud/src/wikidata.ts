// Wikidata lookups for the online studio's catalog: a port of clip-studio/catalog.py.
// Wikidata only supplies wrong-option candidates; correct answers always come from
// facts the designer verified.

import { HttpError } from './lib.js';

const API = 'https://www.wikidata.org/w/api.php';
const SPARQL = 'https://query.wikidata.org/sparql';
// Wikimedia asks automated clients for a descriptive User-Agent. It names the tool only.
export const USER_AGENT = 'FootballQuizStudio/1.0 (online football quiz authoring tool)';
const FOOTBALLER = 'Q937857';
const CLUB = 'Q476028';
const NATIONAL_TEAMS = new Set(['Q6979593', 'Q135408445']);
const NOT_SENIOR = /under-?\d+|\bu-?\d{2}\b|youth|reserves?|academy|\bII\b|\bB\b|Atl[eè]tic|Castilla|Juvenil|olympic/i;
const CONFEDERATIONS = ['UEFA', 'CONMEBOL', 'CONCACAF', 'CAF', 'AFC', 'OFC'];

export type Entity = Record<string, unknown> & { id: string; type: 'player' | 'team'; name: string };

/** Not found or not a footballer: 404. */
export class NotFound extends HttpError { constructor(message: string) { super(404, message); } }
/** Wikidata could not be reached or refused: 502, so the panel says so plainly. */
export class Unreachable extends HttpError { constructor(message: string) { super(502, message); } }

export const foldName = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const slug = (s: string) => foldName(s).replace(/ /g, '-');

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function httpJson(url: string, fetcher: typeof fetch = fetch, tries = 3): Promise<Json> {
  for (let attempt = 0; attempt < tries; attempt++) {
    let r: Response;
    try {
      r = await fetcher(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' } });
    } catch {
      throw new Unreachable('Wikidata could not be reached. Type the options yourself, or try again later.');
    }
    if (r.status === 429 && attempt < tries - 1) {
      await new Promise(res => setTimeout(res, Math.min(5000, 1000 * (Number(r.headers.get('retry-after')) || 2 ** attempt))));
      continue;
    }
    if (r.status === 429) throw new Unreachable('Wikidata is limiting requests right now. Wait a minute, then try again.');
    if (!r.ok) throw new Unreachable(`Wikidata returned an error (${r.status}). Type the options yourself, or try again later.`);
    try { return await r.json(); } catch { throw new Unreachable('Wikidata sent an answer that could not be read. Try again later.'); }
  }
  throw new Unreachable('Wikidata could not be reached.');
}

const labelOf = (e: Json): string => e?.labels?.en?.value ?? '';
const aliasesOf = (e: Json): string[] => (e?.aliases?.en ?? []).map((a: Json) => a.value).slice(0, 6);
const valueId = (claim: Json): string | null => {
  const v = (claim?.mainsnak ?? claim)?.datavalue?.value;
  return v && typeof v === 'object' ? v.id ?? null : null;
};
const instanceIds = (e: Json) => new Set<string>((e?.claims?.P31 ?? []).map(valueId).filter(Boolean));
function yearOf(claims: Json[] | undefined): number | null {
  for (const c of claims ?? []) {
    const v = (c?.mainsnak ?? c)?.datavalue?.value;
    const m = typeof v?.time === 'string' ? v.time.match(/^[+-](\d{4})/) : null;
    if (m) return Number(m[1]);
  }
  return null;
}
function isNational(e: Json) {
  const label = labelOf(e);
  return [...instanceIds(e)].some(id => NATIONAL_TEAMS.has(id))
    || (/national (?:association )?football team$/.test(label) && !NOT_SENIOR.test(label) && !/women/i.test(label));
}
function entityKind(e: Json): 'player' | 'team' | null {
  if ((e?.claims?.P106 ?? []).map(valueId).includes(FOOTBALLER)) return 'player';
  if (instanceIds(e).has(CLUB) || isNational(e)) return 'team';
  return null;
}
const CLUB_AFFIX = /^(?:A\.?F\.?C\.?|F\.?C\.?|S\.?S\.?C\.?|A\.?S\.?|S\.?L\.?|R\.?C\.?D\.?)\s+|\s+(?:A\.?F\.?C\.?|F\.?C\.?|C\.?F\.?|S\.?C\.?|C\.?D\.?)$/;
export function shortTeam(label: string) {
  let name = label.replace(/\s+(?:men's\s+)?national\s+(?:association\s+)?football\s+team$/i, '').trim();
  for (let i = 0; i < 2; i++) name = name.replace(CLUB_AFFIX, '').trim();
  return name || label;
}
function positionCode(labels: string[]) {
  const text = labels.join(' ').toLowerCase();
  for (const [code, words] of [['GK', ['goalkeeper']], ['FW', ['forward', 'striker', 'winger']], ['MF', ['midfielder']], ['DF', ['defender', 'back', 'sweeper']]] as const) {
    if (words.some(w => text.includes(w))) return code;
  }
  return undefined;
}
const fame = (sitelinks: number) => (sitelinks >= 70 ? 5 : sitelinks >= 40 ? 4 : sitelinks >= 20 ? 3 : sitelinks >= 8 ? 2 : 1);
function clean<T extends Record<string, unknown>>(d: T): T {
  return Object.fromEntries(Object.entries(d).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length))) as T;
}

export class Wikidata {
  constructor(private fetcher: typeof fetch = fetch) {}

  private async api(params: Record<string, string>) {
    const d = await httpJson(`${API}?${new URLSearchParams({ ...params, format: 'json' })}`, this.fetcher);
    if (d?.error) throw new Unreachable(`Wikidata refused the request (${d.error.code ?? 'error'}). Wait a minute, then try again.`);
    return d;
  }

  private async search(name: string): Promise<string[]> {
    const hits: Json[] = (await this.api({ action: 'wbsearchentities', search: name, language: 'en', type: 'item', limit: '7' })).search ?? [];
    const football = hits.filter(h => /football|soccer/i.test(h.description ?? '')).map(h => h.id);
    return [...football, ...hits.map(h => h.id).filter(id => !football.includes(id))];
  }

  private async entities(ids: string[], props = 'labels|aliases|claims|sitelinks'): Promise<Record<string, Json>> {
    const out: Record<string, Json> = {};
    for (let i = 0; i < ids.length; i += 50) {
      Object.assign(out, (await this.api({ action: 'wbgetentities', ids: ids.slice(i, i + 50).join('|'), props, languages: 'en' })).entities ?? {});
    }
    return out;
  }

  private async labels(ids: string[]) {
    const unique = [...new Set(ids)].sort();
    if (!unique.length) return {} as Record<string, string>;
    return Object.fromEntries(Object.entries(await this.entities(unique, 'labels')).map(([k, v]) => [k, labelOf(v)]));
  }

  /** Finds a player or team by name and returns it as a catalog entity. */
  async lookup(name: string, kind: 'player' | 'team' | null): Promise<Entity> {
    const ids = await this.search(name);
    if (!ids.length) throw new NotFound(`Wikidata has no match for "${name}".`);
    const found = await this.entities(ids.slice(0, 2));
    for (const qid of ids.slice(0, 2)) {
      const e = found[qid] ?? {};
      const k = entityKind(e);
      if (k && (!kind || k === kind)) return k === 'player' ? this.player(qid, e) : this.team(qid, e);
    }
    throw new NotFound(`No footballer or football team named "${name}" on Wikidata.`);
  }

  private async player(qid: string, e: Json): Promise<Entity> {
    const claims = e.claims ?? {};
    const stints = [...(claims.P54 ?? [])]
      .sort((a: Json, b: Json) => (yearOf(a.qualifiers?.P580) ?? 0) - (yearOf(b.qualifiers?.P580) ?? 0))
      .map((st: Json) => ({ wikidata: valueId(st), from: yearOf(st.qualifiers?.P580), to: yearOf(st.qualifiers?.P582) }))
      .filter(s => s.wikidata) as { wikidata: string; from: number | null; to: number | null }[];
    const nation = ((claims.P1532?.length ? claims.P1532 : claims.P27) ?? []).map(valueId).filter(Boolean) as string[];
    const positions = (claims.P413 ?? []).map(valueId).filter(Boolean) as string[];
    const names = await this.labels([...stints.map(s => s.wikidata), ...nation, ...positions]);
    const senior = stints.filter(s => names[s.wikidata] && !NOT_SENIOR.test(names[s.wikidata]!));
    const starts = senior.map(s => s.from).filter((y): y is number => !!y);
    const ends = senior.map(s => s.to).filter((y): y is number => !!y);
    const openEnded = senior.some(s => s.from && !s.to);
    return clean({
      id: `player:${slug(labelOf(e))}`, type: 'player' as const, name: labelOf(e), aliases: aliasesOf(e),
      nationality: nation.map(n => names[n]).find(Boolean) ?? null,
      position: positionCode(positions.map(p => names[p] ?? '')),
      born: yearOf(claims.P569),
      active: starts.length ? [Math.min(...starts), openEnded || !ends.length ? null : Math.max(...ends)] : null,
      teams: senior.map(s => clean({ name: shortTeam(names[s.wikidata]!), from: s.from, to: s.to, wikidata: s.wikidata })),
      fame: fame(Object.keys(e.sitelinks ?? {}).length), wikidata: qid,
    });
  }

  private async team(qid: string, e: Json): Promise<Entity> {
    const claims = e.claims ?? {};
    const national = isNational(e);
    const country = (claims.P17 ?? []).map(valueId).filter(Boolean) as string[];
    const members = (claims.P463 ?? []).map(valueId).filter(Boolean) as string[];
    const names = await this.labels([...country, ...members]);
    const confed = members.flatMap(m => CONFEDERATIONS.filter(c => (names[m] ?? '').includes(c)))[0] ?? null;
    const name = shortTeam(labelOf(e));
    return clean({
      id: `team:${slug(name)}`, type: 'team' as const, name,
      aliases: [labelOf(e), ...aliasesOf(e)].filter(a => a !== name),
      kind: national ? 'national' : 'club',
      country: national ? name : country.map(c => names[c]).find(Boolean) ?? null,
      confederation: national ? confed : null,
      fame: fame(Object.keys(e.sitelinks ?? {}).length), wikidata: qid,
    });
  }

  /** Players who were at the same clubs at the same time: good wrong options. */
  async teammates(player: Entity, limit = 40): Promise<Entity[]> {
    const out = new Map<string, Entity>();
    const stints = ((player.teams as Json[]) ?? []).filter(s => s && typeof s === 'object' && s.wikidata).slice(0, 6);
    for (const stint of stints) {
      const query = SPARQL_TEAMMATES.replace('%TEAM%', stint.wikidata).replace('%LO%', String(stint.from || 1850)).replace('%HI%', String(stint.to || 2100)).replace('%LIMIT%', String(limit));
      const rows = await httpJson(`${SPARQL}?${new URLSearchParams({ query, format: 'json' })}`, this.fetcher);
      for (const b of rows?.results?.bindings ?? []) {
        const qid = String(b.p?.value ?? '').split('/').pop()!;
        const name = b.pLabel?.value ?? '';
        if (!name || name === qid || qid === player.wikidata) continue;
        const v = (k: string): string | undefined => b[k]?.value;
        const from = v('from') ? Number(v('from')!.slice(0, 4)) : null;
        const to = v('to') ? Number(v('to')!.slice(0, 4)) : null;
        const found = clean({
          id: `player:${slug(name)}`, type: 'player' as const, name,
          nationality: v('nation'), position: positionCode((v('positions') ?? '').split('|')),
          born: v('born') ? Number(v('born')!.slice(0, 4)) : null,
          active: from ? [from, to] : null,
          teams: [clean({ name: stint.name, from, to, wikidata: stint.wikidata })],
          fame: fame(Number(v('links') ?? 0)), wikidata: qid, partial: true,
        }) as Entity;
        const old = out.get(found.id);
        if (old) {
          // Seen at another club: keep one entry with both stints and the widest career span.
          old.teams = [...(old.teams as Json[] ?? []), ...(found.teams as Json[] ?? [])];
          const a = old.active as [number, number | null] | undefined, f = found.active as [number, number | null] | undefined;
          if (a && f) old.active = [Math.min(a[0], f[0]), a[1] === null || f[1] === null ? null : Math.max(a[1], f[1])];
        } else out.set(found.id, found);
      }
    }
    return [...out.values()];
  }
}

const SPARQL_TEAMMATES = `
SELECT ?p ?pLabel ?nation ?born ?from ?to ?links (GROUP_CONCAT(DISTINCT ?posLabel; separator="|") AS ?positions) WHERE {
  ?p p:P54 ?st . ?st ps:P54 wd:%TEAM% .
  OPTIONAL { ?st pq:P580 ?from } OPTIONAL { ?st pq:P582 ?to }
  FILTER(!BOUND(?from) || YEAR(?from) <= %HI%) FILTER(!BOUND(?to) || YEAR(?to) >= %LO%)
  ?p wdt:P106 wd:Q937857 ; wikibase:sitelinks ?links .
  OPTIONAL { ?p wdt:P1532 ?n . ?n rdfs:label ?nation FILTER(LANG(?nation) = "en") }
  OPTIONAL { ?p wdt:P569 ?born }
  OPTIONAL { ?p wdt:P413 ?pos . ?pos rdfs:label ?posLabel FILTER(LANG(?posLabel) = "en") }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} GROUP BY ?p ?pLabel ?nation ?born ?from ?to ?links ORDER BY DESC(?links) LIMIT %LIMIT%
`;
