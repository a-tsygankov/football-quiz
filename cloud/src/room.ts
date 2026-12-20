// One live party room. The host's shared screen and every phone hold a WebSocket to this
// Durable Object; it runs the rules in quiz-arena/src/room.ts and sends each screen its own view.
// Sockets use the hibernation API, so an idle room costs nothing between moves.

import { DurableObject } from 'cloudflare:workers';
import {
  createRoom, join, start, hint, lock, tick, next, finish, kick, setConnected, settleSips, view, standings, RoomError,
  pause, resume, closeAnswers, report,
  type Room as RoomState,
} from '../../quiz-arena/src/room.js';
import type { HintRequest } from '../../quiz-arena/src/protocol.js';
import { type Env, randomId, seeded, signedUrl } from './lib.js';

/** A room is deleted this long after it was created or finished. */
const ROOM_TTL = 12 * 60 * 60 * 1000;

interface Stored {
  room: RoomState;
  /** Signed clip paths for the current episode. The original is only sent after the reveal, the glimpse only to phones that used the extra second. */
  media: { redacted: string; original: string; glimpse?: string } | null;
  recorded: boolean;
}

interface Attachment { role: 'host' | 'player'; playerId?: string }

type ClientMessage =
  | { type: 'hello'; role: 'host'; token: string }
  | { type: 'hello'; role: 'player'; name?: string; token?: string }
  | { type: 'start' } | { type: 'next' } | { type: 'close' } | { type: 'finish' } | { type: 'kick'; playerId: string }
  | { type: 'pause' } | { type: 'resume' } | { type: 'report'; questionId: string; reason: string }
  | { type: 'hint'; request: HintRequest } | { type: 'lock'; answers: unknown } | { type: 'sips'; skip: boolean }
  | { type: 'ping' };

export class Room extends DurableObject<Env> {
  private stored: Stored | null = null;

  private async load(): Promise<Stored | null> {
    this.stored ??= (await this.ctx.storage.get<Stored>('room')) ?? null;
    return this.stored;
  }

  private async save() {
    const s = this.stored!;
    await this.ctx.storage.put('room', s);
    const r = s.room;
    const deadline = r.phase === 'answering' && r.round?.pausedAt == null ? r.round?.deadline : null;
    await this.ctx.storage.setAlarm(deadline ?? (r.finishedAt ?? r.createdAt) + ROOM_TTL);
  }

  /** Called once by the Worker. Returns false when the code is already taken. */
  async init(data: Pick<RoomState, 'code' | 'pack' | 'episodes' | 'refs' | 'rules' | 'hostToken'>): Promise<boolean> {
    if (await this.load()) return false;
    this.stored = { room: createRoom(data, Date.now()), media: null, recorded: false };
    await this.save();
    return true;
  }

  async exists(): Promise<boolean> { return !!(await this.load()); }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (!(await this.load())) return new Response('This room does not exist.', { status: 404 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const s = await this.load();
    if (!s) { ws.close(4404, 'This room has closed.'); return; }
    let msg: ClientMessage;
    try { msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw)); } catch { return; }
    if (msg.type === 'ping') { ws.send('{"type":"pong"}'); return; }
    const now = Date.now();
    const me = ws.deserializeAttachment() as Attachment | null;
    try {
      if (msg.type === 'hello') {
        if (msg.role === 'host') {
          if (msg.token !== s.room.hostToken) throw new RoomError('This screen is not the host of the room.');
          ws.serializeAttachment({ role: 'host' } satisfies Attachment);
        } else {
          const player = join(s.room, msg, randomId, now);
          // Another phone with the same seat is replaced.
          for (const other of this.ctx.getWebSockets()) {
            const a = other.deserializeAttachment() as Attachment | null;
            if (other !== ws && a?.playerId === player.id) other.close(4000, 'Opened on another device.');
          }
          ws.serializeAttachment({ role: 'player', playerId: player.id } satisfies Attachment);
        }
      } else if (!me) {
        throw new RoomError('Say hello first.');
      } else if (me.role === 'host') {
        const r = s.room;
        if (msg.type === 'start') { start(r, now); await this.signRound(); }
        else if (msg.type === 'next') { next(r, now); if (r.phase === 'answering') await this.signRound(); }
        else if (msg.type === 'close') closeAnswers(r, now);
        else if (msg.type === 'pause') pause(r, now);
        else if (msg.type === 'resume') resume(r, now);
        else if (msg.type === 'finish') finish(r, now);
        else if (msg.type === 'kick') {
          kick(r, msg.playerId, now);
          for (const other of this.ctx.getWebSockets()) {
            if ((other.deserializeAttachment() as Attachment | null)?.playerId === msg.playerId) other.close(4001, 'The host removed you from the room.');
          }
        } else throw new RoomError('The host cannot do that.');
      } else {
        const id = me.playerId!;
        if (msg.type === 'hint') {
          const ep = s.room.round ? s.room.episodes[s.room.round.index] : undefined;
          const random = await seeded(s.room.code, id, ep?.id ?? '', msg.request.type === 'fiftyFifty' ? msg.request.questionId : msg.request.type);
          hint(s.room, id, msg.request, random);
        } else if (msg.type === 'lock') lock(s.room, id, msg.answers, now);
        else if (msg.type === 'sips') settleSips(s.room, id, msg.skip === true);
        else if (msg.type === 'report') {
          const rep = report(s.room, id, msg.questionId, msg.reason);
          // Stored at once, like a solo game's report: one per question for each player in this room.
          await this.env.DB.prepare(`INSERT INTO quiz_question_reports (game_id, pack_id, episode_id, version, question_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (game_id, episode_id, question_id) DO UPDATE SET reason = excluded.reason, created_at = excluded.created_at`)
            .bind(`room-${s.room.code}-${id}`, s.room.pack.id, rep.episodeId, rep.version, rep.questionId, rep.reason, new Date(now).toISOString()).run();
        }
        else throw new RoomError('Players cannot do that.');
      }
    } catch (e) {
      if (!(e instanceof RoomError)) console.error(e);
      ws.send(JSON.stringify({ type: 'error', message: e instanceof RoomError ? e.message : 'Something went wrong. Try again.' }));
      if (msg.type === 'hello') ws.close(4003, 'Could not join');
      return;
    }
    await this.after();
  }

  async webSocketClose(ws: WebSocket) {
    const s = await this.load();
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!s || a?.role !== 'player' || !a.playerId) return;
    // Another socket may still hold this seat (a second tab or a quick reconnect).
    const still = this.ctx.getWebSockets().some(o => o !== ws && (o.deserializeAttachment() as Attachment | null)?.playerId === a.playerId);
    if (still) return;
    setConnected(s.room, a.playerId, false, Date.now());
    await this.after();
  }

  async webSocketError(ws: WebSocket) { await this.webSocketClose(ws); }

  async alarm() {
    const s = await this.load();
    if (!s) return;
    const now = Date.now();
    if (now >= (s.room.finishedAt ?? s.room.createdAt) + ROOM_TTL) {
      for (const ws of this.ctx.getWebSockets()) ws.close(4404, 'This room has closed.');
      await this.ctx.storage.deleteAll();
      this.stored = null;
      return;
    }
    tick(s.room, now);
    await this.after();
  }

  private async signRound() {
    const s = this.stored!;
    const ep = s.room.episodes[s.room.round!.index]!;
    const base = new URL('https://room.invalid/');
    s.media = {
      redacted: await signedUrl(this.env, ep.media.redacted, base), original: await signedUrl(this.env, ep.media.original, base),
      ...(ep.media.glimpse ? { glimpse: await signedUrl(this.env, ep.media.glimpse, base) } : {}),
    };
  }

  /** Saves, records a finished game once, and sends every screen its view. */
  private async after() {
    const s = this.stored!;
    if (s.room.phase === 'final' && !s.recorded) {
      s.recorded = true;
      await this.record().catch(e => { console.error(e); s.recorded = false; });
    }
    await this.save();
    const now = Date.now();
    const revealed = s.room.phase === 'reveal' || s.room.phase === 'final';
    const media = s.media ? { redacted: s.media.redacted, ...(revealed ? { original: s.media.original } : {}) } : null;
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (!a) continue;
      const v = view(s.room, a.role === 'host' ? { host: true } : { playerId: a.playerId! }, now);
      const glimpse = s.media?.glimpse && a.playerId && s.room.round?.entries[a.playerId]?.extraSecondUsed ? { glimpse: s.media.glimpse } : {};
      try { ws.send(JSON.stringify({ type: 'state', view: v, media: media && { ...media, ...glimpse } })); } catch { /* closing */ }
    }
  }

  /** Results history and per-question answer counts for difficulty calibration. */
  private async record() {
    const r = this.stored!.room;
    const db = this.env.DB;
    const players = standings(r).map(p => ({ name: p.name, score: p.score, bestStreak: p.bestStreak, eliminated: p.eliminated, drank: p.drank }));
    const stmts = [db.prepare('INSERT INTO quiz_room_results (code, pack_id, preset, players, episodes, created_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(r.code, r.pack.id, r.rules.preset, JSON.stringify(players), r.history.length, new Date(r.createdAt).toISOString(), new Date(r.finishedAt!).toISOString())];
    const stat = db.prepare(`INSERT INTO quiz_question_stats (pack_id, episode_id, version, question_id, answered, correct) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (pack_id, episode_id, version, question_id) DO UPDATE SET answered = answered + excluded.answered, correct = correct + excluded.correct`);
    r.stats.forEach((stats, i) => {
      const [episodeId, version] = r.refs[i]!;
      for (const [qid, [answered, correct]] of Object.entries(stats)) stmts.push(stat.bind(r.pack.id, episodeId, version, qid, answered, correct));
    });
    await db.batch(stmts);
  }
}
