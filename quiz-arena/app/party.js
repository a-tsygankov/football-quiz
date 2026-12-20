// Party rooms: the host's shared screen and the players' phones. Both talk to the room's
// Durable Object over a WebSocket (cloud/src/room.ts); the rules live in room.ts.
import { BASE_POINTS, DIFFICULTY_LABELS } from './scoring.js';
import { REPORT_LABELS, REPORT_REASONS } from './protocol.js';
import { PRESETS, PRESET_IDS, PRESET_LABELS, TEAM_NAMES } from './room.js';
import { wireShell } from './shell.js';
const app = document.querySelector('#app');
const connection = document.querySelector('#connection');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const params = new URLSearchParams(location.search);
const code = (params.get('code') ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
const hostKey = (c) => `party-host-${c}`;
const playerKey = (c) => `party-player-${c}`;
const PRESET_NOTES = {
    classic: 'Standard points, hints allowed, no timer.',
    blitz: '45 seconds per episode, speed bonus, one hint per game.',
    teams: 'Two to four teams; each question goes to the majority vote or the captain.',
    suddenDeath: 'Get nothing right in an episode and you are out.',
    pub: 'The lowest score drinks; a perfect episode hands out sips. 18+ or soft drinks.',
};
function describeRules(r) {
    const parts = [PRESET_LABELS[r.preset]];
    parts.push(r.timer ? `${r.timer} s per episode` : 'no timer');
    if (r.speedBonus)
        parts.push(`speed bonus up to ${Math.round(r.speedBonus * 100)}%`);
    parts.push(r.hintsPerGame === null ? 'hints allowed' : r.hintsPerGame === 0 ? 'no hints' : `${r.hintsPerGame} hint${r.hintsPerGame === 1 ? '' : 's'} per game`);
    if (r.teams)
        parts.push(`${r.teams.count} teams, ${r.teams.captain ? 'captain decides' : 'majority vote'}`);
    if (r.suddenDeath)
        parts.push('sudden death');
    if (r.pub)
        parts.push(r.pub.softDrinks ? 'pub rules with soft drinks' : 'pub rules');
    return parts.join(' · ');
}
const sip = (r, n) => `${n} sip${n === 1 ? '' : 's'}${r.pub?.softDrinks ? ' of your soft drink' : ''}`;
// ---------- Connection ----------
let socket = null;
let hello = null;
let retry = 0;
let stopped = false;
let latest = null;
let clockOffset = 0;
let render = () => { };
let onError = () => { };
function connect() {
    if (stopped || (socket && socket.readyState <= WebSocket.OPEN))
        return;
    connection.textContent = retry ? 'Reconnecting…' : 'Connecting…';
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/rooms/${code}/ws`);
    socket = ws;
    ws.onopen = () => { ws.send(JSON.stringify(hello)); };
    ws.onmessage = event => {
        const m = JSON.parse(String(event.data));
        if (m.type === 'state') {
            retry = 0;
            connection.textContent = '';
            latest = m;
            clockOffset = latest.view.serverTime - Date.now();
            if (latest.view.you)
                localStorage.setItem(playerKey(code), latest.view.you.token);
            render(latest);
        }
        else if (m.type === 'error')
            onError(m.message);
    };
    ws.onclose = event => {
        if (socket !== ws)
            return;
        socket = null;
        if ([4000, 4001, 4003, 4404].includes(event.code)) {
            stopped = true;
            connection.textContent = '';
            if (event.code === 4001)
                localStorage.removeItem(playerKey(code));
            if (event.code !== 4003)
                onError(event.reason || 'Disconnected.');
            return;
        }
        connection.textContent = 'Reconnecting…';
        setTimeout(connect, Math.min(8000, 500 * 2 ** retry++));
    };
}
const send = (m) => {
    if (socket?.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify(m));
    else
        onError('Not connected. Reconnecting…');
};
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !socket && !stopped && hello) {
    retry = 0;
    connect();
} });
window.addEventListener('online', () => { if (!socket && !stopped && hello) {
    retry = 0;
    connect();
} });
setInterval(() => { if (socket?.readyState === WebSocket.OPEN)
    socket.send('{"type":"ping"}'); }, 25_000);
/** Keeps a video playing across re-renders: only a new source restarts it. */
function placeVideo(slot, src, label) {
    if (!slot || !src)
        return;
    let v = document.querySelector('#clip');
    if (!v) {
        v = document.createElement('video');
        v.id = 'clip';
        Object.assign(v, { muted: true, loop: true, autoplay: true, controls: true, playsInline: true });
    }
    if (v.dataset.src !== src) {
        v.dataset.src = src;
        v.src = src;
        void v.play().catch(() => { });
    }
    v.setAttribute('aria-label', label);
    slot.replaceChildren(v);
}
/** Time left; while paused it stands at what was left when the host paused. */
function timerText(deadline, pausedAt) {
    if (deadline === null)
        return pausedAt !== undefined ? 'Paused' : '';
    const left = Math.max(0, Math.ceil((deadline - (pausedAt ?? Date.now() + clockOffset)) / 1000));
    return `${pausedAt !== undefined ? 'Paused · ' : ''}${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}
setInterval(() => {
    const el = document.querySelector('#timer');
    const d = latest?.view.round?.deadline ?? null;
    if (el && latest?.view.phase === 'answering' && d !== null && latest.view.round?.pausedAt === undefined) {
        el.textContent = timerText(d);
        el.classList.toggle('low', d - (Date.now() + clockOffset) < 10_000);
    }
}, 250);
const teamOf = (v, id) => {
    const t = v.players.find(p => p.id === id)?.team;
    return t === null || t === undefined ? '' : TEAM_NAMES[t] ?? '';
};
function teamBoard(v) {
    if (!v.teams)
        return '';
    const name = (id) => v.players.find(p => p.id === id)?.name ?? '';
    return `<ol class="board teams">${v.teams.map((t, i) => `<li><span class="rank">${i + 1}</span><span class="who"><strong>Team ${esc(t.name)}</strong><br><small>${t.members.map(name).map(esc).join(', ') || 'No players yet'}</small></span><b>${t.score} pts</b></li>`).join('')}</ol>`;
}
function board(v, opts = {}) {
    return `${teamBoard(v)}<ol class="board">${v.players.map((p, i) => `
    <li class="${p.eliminated ? 'out' : ''} ${p.connected ? '' : 'offline'}">
      <span class="rank">${i + 1}</span>
      ${opts.status ? `<span class="status-dot ${p.locked ? 'done' : ''}" aria-hidden="true"></span>` : ''}
      <span class="who">${esc(p.name)}${p.id === opts.you ? ' (you)' : ''}${p.team !== null ? ` · ${esc(TEAM_NAMES[p.team] ?? '')}` : ''}${p.eliminated ? ' · out' : ''}${opts.status ? (p.locked ? ' · locked in' : p.eliminated ? '' : ' · answering') : ''}</span>
      ${v.rules.pub ? `<small>${p.drank} drunk${p.owes ? `, owes ${p.owes}` : ''}</small>` : ''}
      <b>${p.score} pts</b>
      ${opts.kick ? `<button class="link" data-kick="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">Remove</button>` : ''}
    </li>`).join('')}</ol>`;
}
function questionList(qs, reveal) {
    return qs.map((q, i) => `<div class="question"><strong><span class="num">${i + 1}</span>${esc(q.prompt)}</strong>
    <div class="meta"><span class="level level-${q.difficulty}">${DIFFICULTY_LABELS[q.difficulty]} · ${BASE_POINTS[q.difficulty]}</span>${q.optional ? '<span class="pill">Bonus</span>' : ''}</div>
    <div class="options">${q.options.map(o => {
        const right = reveal && reveal.correct[q.id] === o.id;
        return `<div class="option ${right ? 'correct' : ''}">${esc(o.label)}${reveal ? `<span class="picks">${reveal.picks[q.id]?.[o.id] ?? 0}</span>` : ''}</div>`;
    }).join('')}</div></div>`).join('');
}
// ---------- Host: set up a room ----------
async function setup() {
    document.body.classList.add('host');
    let packs = [];
    let note = '';
    try {
        packs = (await (await fetch('/quiz/packs.json', { cache: 'no-store' })).json()).packs.filter(p => p.mode === 'server');
    }
    catch {
        note = 'Could not load the packs. Check your connection.';
    }
    let recent = [];
    try {
        const r = await fetch('/api/rooms/recent', { cache: 'no-store' });
        if (r.ok)
            recent = (await r.json()).rooms;
    }
    catch { /* offline or local service */ }
    if (!packs.length && !note)
        note = 'Party rooms run on the online Quiz Arena. Publish a pack from Clip Studio, then open the online link.';
    app.innerHTML = `
    <h1 tabindex="-1">Party room</h1>
    <p class="lead">One shared screen shows the clips; everyone answers on their phone.</p>
    <section>
      <h2>Join a room</h2>
      <form id="joinForm" class="row"><label style="flex:1">Room code<input id="joinCode" maxlength="4" autocapitalize="characters" autocomplete="off" required></label><button>Join</button></form>
    </section>
    <section>
      <h2>Host a room</h2>
      ${note ? `<p class="warn">${esc(note)}</p>` : ''}
      <form id="hostForm" ${packs.length ? '' : 'hidden'}>
        <label>Pack<select id="pack">${packs.map(p => `<option value="${esc(p.id)}">${esc(p.title)} (${p.episodes} episodes)</option>`).join('')}</select></label>
        <fieldset><legend>Rules</legend><div class="presets">${PRESET_IDS.map(id => `<label><input type="radio" name="preset" value="${id}" ${id === 'classic' ? 'checked' : ''}><span><strong>${PRESET_LABELS[id]}</strong><br><small>${PRESET_NOTES[id]}</small></span></label>`).join('')}</div>
        <div class="fields">
          <label>Seconds per episode (empty: no timer)<input id="timer" type="number" min="10" max="600" inputmode="numeric"></label>
          <label>Hints per player per game (empty: any)<input id="hints" type="number" min="0" max="50" inputmode="numeric"></label>
          <label>Speed bonus, % of points<input id="speed" type="number" min="0" max="100" inputmode="numeric"></label>
        </div>
        <div id="teamFields" class="fields" hidden>
          <label>Number of teams<input id="teamCount" type="number" min="2" max="4" value="2"></label>
          <label class="toggle"><input id="captain" type="checkbox"> The captain (first to join) decides</label>
        </div>
        <label class="toggle"><input id="sudden" type="checkbox"> Sudden death</label>
        <div id="pubFields" hidden>
          <label class="toggle"><input id="soft" type="checkbox"> Soft drinks instead of alcohol</label>
          <label class="toggle"><input id="adults" type="checkbox"> Everyone playing is 18 or older</label>
          <div class="fields">
            <label>Sips for the lowest score<input id="loserSips" type="number" min="1" max="5"></label>
            <label>Sips a perfect episode hands out<input id="perfectGives" type="number" min="0" max="5"></label>
            <label>Points to skip a sip<input id="skipCost" type="number" min="0" max="1000"></label>
          </div>
        </div></fieldset>
        <p id="hostError" class="warn" role="alert"></p>
        <button id="create">Create room</button>
      </form>
    </section>
    ${recent.length ? `<section><h2>Recent games</h2><ul class="episodes">${recent.map(r => `<li>${esc(new Date(r.finishedAt).toLocaleString())} · ${esc(PRESET_LABELS[r.preset] ?? r.preset)} · ${r.players.slice(0, 3).map(p => `${esc(p.name)} ${p.score}`).join(', ')}</li>`).join('')}</ul></section>` : ''}`;
    const $ = (id) => document.getElementById(id);
    const fill = (id) => {
        const r = PRESETS[id];
        $('timer').value = r.timer ? String(r.timer) : '';
        $('hints').value = r.hintsPerGame === null ? '' : String(r.hintsPerGame);
        $('speed').value = String(Math.round(r.speedBonus * 100));
        $('sudden').checked = r.suddenDeath;
        $('pubFields').hidden = !r.pub;
        $('teamFields').hidden = !r.teams;
        const pub = PRESETS.pub.pub;
        $('loserSips').value = String(pub.loserSips);
        $('perfectGives').value = String(pub.perfectGives);
        $('skipCost').value = String(pub.skipCost);
    };
    fill('classic');
    document.querySelectorAll('input[name=preset]').forEach(r => { r.onchange = () => fill(r.value); });
    $('joinForm').onsubmit = e => {
        e.preventDefault();
        location.href = `/quiz/party?code=${encodeURIComponent($('joinCode').value.toUpperCase())}`;
    };
    $('hostForm').onsubmit = async (e) => {
        e.preventDefault();
        const preset = document.querySelector('input[name=preset]:checked').value;
        const num = (id) => { const v = $(id).value.trim(); return v === '' ? null : Number(v); };
        const rules = {
            preset, timer: num('timer'), hintsPerGame: num('hints'), speedBonus: (num('speed') ?? 0) / 100, suddenDeath: $('sudden').checked,
            pub: preset === 'pub' ? { softDrinks: $('soft').checked, loserSips: num('loserSips'), perfectGives: num('perfectGives'), skipCost: num('skipCost') } : null,
            teams: preset === 'teams' ? { count: num('teamCount') ?? 2, captain: $('captain').checked } : null,
            adultsConfirmed: $('adults').checked,
        };
        const button = $('create');
        button.disabled = true;
        button.textContent = 'Creating…';
        try {
            const r = await fetch('/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ packId: $('pack').value, rules }) });
            const d = await r.json();
            if (!r.ok)
                throw new Error(d.error || 'Could not create the room.');
            localStorage.setItem(hostKey(d.code), d.hostToken);
            location.href = `/quiz/party?code=${d.code}&host=1`;
        }
        catch (err) {
            $('hostError').textContent = err.message;
            button.disabled = false;
            button.textContent = 'Create room';
        }
    };
}
// ---------- Host: the shared screen ----------
function hostScreen(token) {
    document.body.classList.add('host');
    hello = { type: 'hello', role: 'host', token };
    const joinUrl = `${location.origin}/quiz/party?code=${code}`;
    let error = '';
    onError = message => { error = message; if (latest)
        render(latest);
    else
        app.innerHTML = `<p class="warn" role="alert">${esc(message)}</p><p><a href="/quiz/party">Set up a new room</a></p>`; };
    /** Players can join after the start, so the shared screen keeps a small QR code in view. */
    const lateJoin = () => `<section class="join small" aria-label="Join this room">
      <img src="/api/rooms/${code}/qr.svg" alt="QR code to join room ${code}">
      <div><p><small>Join late: scan, or open ${esc(joinUrl.replace(/^https?:\/\//, '').replace(/\?.*$/, ''))} and enter</small></p><p class="code">${code}</p></div></section>`;
    render = ({ view: v, media }) => {
        const r = v.round;
        const head = `<div class="row"><h1 tabindex="-1">${esc(v.pack.title)}</h1><small>Room <strong>${code}</strong> · ${esc(describeRules(v.rules))}</small></div>
      ${error ? `<p class="warn" role="alert">${esc(error)}</p>` : ''}`;
        error = '';
        if (v.phase === 'lobby') {
            app.innerHTML = `${head}
        <section class="join"><img src="/api/rooms/${code}/qr.svg" alt="QR code to join room ${code}">
          <div><p>Join on your phone at <strong>${esc(joinUrl.replace(/^https?:\/\//, ''))}</strong> or scan the code. Room code:</p><p class="code">${code}</p></div></section>
        <section><h2>${v.players.length} player${v.players.length === 1 ? '' : 's'}</h2>${v.players.length ? board(v, { kick: true }) : '<p>Waiting for players…</p>'}</section>
        <div class="row"><button id="start" ${v.players.length ? '' : 'disabled'}>Start the game</button><button id="end" class="secondary">End room</button></div>`;
        }
        else if (v.phase === 'answering' && r) {
            const waiting = v.players.filter(p => !p.eliminated && p.connected && !p.locked).length;
            app.innerHTML = `${head}
        <div class="stage"><div>
          <div class="row"><h2>Episode ${r.index + 1} of ${v.episodeCount}</h2><span id="timer" class="timer">${timerText(r.deadline, r.pausedAt)}</span></div>
          ${r.episode.intro ? `<p class="lead">${esc(r.episode.intro)}</p>` : ''}
          <figure class="clip" id="videoSlot"></figure>
          ${questionList(r.episode.questions)}
        </div><aside>
          <section><h2>${waiting ? `Waiting for ${waiting}` : 'Everyone is in'}</h2>${board(v, { status: true, kick: true })}</section>
          ${lateJoin()}
          ${r.pausedAt !== undefined ? '<p class="lead" role="status">Paused. Phones cannot answer until you resume.</p><button id="resume">Resume</button>' : '<button id="pause" class="secondary">Pause</button>'}
          <button id="close" class="secondary">Close answers now</button> <button id="end" class="link">End the game</button>
        </aside></div>`;
            placeVideo(document.getElementById('videoSlot'), media?.redacted, 'Redacted clip');
        }
        else if (v.phase === 'reveal' && r?.reveal) {
            const out = r.reveal.outcomes;
            const last = r.index + 1 >= v.episodeCount;
            app.innerHTML = `${head}
        <div class="stage"><div>
          <h2>Episode ${r.index + 1} of ${v.episodeCount}: the answers</h2>
          <figure class="clip" id="videoSlot"></figure>
          <p class="lead">${esc(r.reveal.text)}</p>
          ${questionList(r.episode.questions, r.reveal)}
        </div><aside>
          <section><h2>This episode</h2><table class="results"><tr><th>Player</th><th>Points</th></tr>${v.players.filter(p => out[p.id]).map(p => {
                const o = out[p.id];
                const extra = [o.speedBonus ? `+${o.speedBonus} speed` : '', o.result.perfect ? 'perfect' : '', o.eliminated ? 'out' : '', o.drinks ? `drinks ${o.drinks}` : '', o.gives ? `hands out ${o.gives}` : ''].filter(Boolean).join(', ');
                return `<tr><td>${esc(p.name)}${p.team !== null ? ` <small>${esc(teamOf(v, p.id))}</small>` : ''}${extra ? `<br><small>${esc(extra)}</small>` : ''}</td><td>${o.total >= 0 ? '+' : ''}${o.total}</td></tr>`;
            }).join('')}</table></section>
          <section><h2>Scores</h2>${board(v)}</section>
          ${lateJoin()}
          <button id="next">${last ? 'See final scores' : 'Next episode'}</button>
        </aside></div>`;
            placeVideo(document.getElementById('videoSlot'), media?.original, 'Original clip');
        }
        else if (v.phase === 'final') {
            const winner = v.teams ? { name: `Team ${v.teams[0].name}` } : v.players[0];
            app.innerHTML = `${head}
        <h2>Final whistle${winner ? `: ${esc(winner.name)} wins` : ''}</h2>
        ${board(v)}
        <section><h2>By episode</h2><table class="results"><tr><th>Player</th>${v.history.map((_, i) => `<th>${i + 1}</th>`).join('')}<th>Total</th></tr>
          ${v.players.map(p => `<tr><td>${esc(p.name)}</td>${v.history.map(h => `<td>${h[p.id] ?? '–'}</td>`).join('')}<td><b>${p.score}</b></td></tr>`).join('')}</table></section>
        <div class="row"><a href="/quiz/party"><button>New room</button></a><a href="/quiz/">Solo play</a></div>`;
        }
        const on = (id, fn) => { const el = document.getElementById(id); if (el)
            el.onclick = fn; };
        on('start', () => send({ type: 'start' }));
        on('next', () => send({ type: 'next' }));
        on('close', () => send({ type: 'close' }));
        on('pause', () => send({ type: 'pause' }));
        on('resume', () => send({ type: 'resume' }));
        on('end', () => { if (confirm('End the game for everyone now?'))
            send({ type: 'finish' }); });
        document.querySelectorAll('[data-kick]').forEach(b => { b.onclick = () => send({ type: 'kick', playerId: b.dataset.kick }); });
    };
    app.innerHTML = '<p>Connecting to the room…</p>';
    connect();
}
const drafts = new Map();
const draftFor = (episodeId) => {
    let d = drafts.get(episodeId);
    if (!d) {
        try {
            d = JSON.parse(sessionStorage.getItem(`party-draft-${code}-${episodeId}`) ?? '');
        }
        catch {
            d = { answers: {} };
        }
        drafts.set(episodeId, d);
    }
    return d;
};
const saveDraft = (episodeId) => sessionStorage.setItem(`party-draft-${code}-${episodeId}`, JSON.stringify(draftFor(episodeId)));
function joinForm(message = '') {
    hello = null;
    app.innerHTML = `<h1 tabindex="-1">Join room ${esc(code)}</h1>
    <form id="nameForm"><label>Your name<input id="name" maxlength="24" autocomplete="nickname" required value="${esc(localStorage.getItem('party-name') ?? '')}"></label>
    <p class="warn" role="alert">${esc(message)}</p><button>Join</button></form>`;
    document.getElementById('nameForm').onsubmit = e => {
        e.preventDefault();
        const name = document.getElementById('name').value.trim();
        localStorage.setItem('party-name', name);
        hello = { type: 'hello', role: 'player', name };
        stopped = false;
        connect();
    };
    document.getElementById('name')?.focus();
}
function phone() {
    const token = localStorage.getItem(playerKey(code));
    let error = '';
    onError = message => {
        if (!latest?.view.you) {
            // Joining failed: the name is taken, the room is gone or full.
            socket?.close();
            localStorage.removeItem(playerKey(code));
            joinForm(message);
            return;
        }
        error = message;
        render(latest);
    };
    render = ({ view: v, media }) => {
        const me = v.you;
        const player = v.players.find(p => p.id === me.id);
        const r = v.round;
        const myTeam = player && player.team !== null ? v.teams?.find(t => t.index === player.team) : undefined;
        const head = `<div class="row"><h2 tabindex="-1">${esc(player?.name ?? '')}${myTeam ? ` · Team ${esc(myTeam.name)}` : ''}</h2><strong>${myTeam ? `Team ${myTeam.score}` : player?.score ?? 0} pts</strong></div>
      ${myTeam && v.phase === 'answering' ? `<p><small>${v.rules.teams?.captain ? 'Your captain\'s answers count; if the captain does not lock in, the majority vote does.' : 'Each question goes to your team\'s majority vote.'}</small></p>` : ''}
      ${error ? `<p class="warn" role="alert">${esc(error)}</p>` : ''}`;
        error = '';
        const rank = v.players.findIndex(p => p.id === me.id) + 1;
        if (v.phase === 'lobby') {
            app.innerHTML = `${head}<section><p class="lead">You're in room ${code}. Waiting for the host to start.</p><p><small>${esc(describeRules(v.rules))}</small></p></section>${board(v, { you: me.id })}`;
        }
        else if (v.phase === 'answering' && r) {
            const entry = me.entry;
            if (r.pausedAt !== undefined && !player?.eliminated) {
                app.innerHTML = `${head}<section><p class="lead" role="status">The host paused the game. Your answers so far are kept.</p><span id="timer" class="timer">${timerText(r.deadline, r.pausedAt)}</span></section>`;
            }
            else if (player?.eliminated) {
                app.innerHTML = `${head}<section><p class="lead">You're out of this game. Watch the big screen and cheer.</p></section>${board(v, { you: me.id })}`;
            }
            else if (entry?.lockedAt) {
                const waiting = v.players.filter(p => !p.eliminated && p.connected && !p.locked).length;
                app.innerHTML = `${head}<section><p class="lead">Locked in. ${waiting ? `Waiting for ${waiting} more.` : 'Revealing…'}</p><span id="timer" class="timer">${timerText(r.deadline, r.pausedAt)}</span></section>`;
            }
            else {
                const d = draftFor(r.episode.id);
                const removed = entry?.removed ?? {};
                const hintsLeft = me.hintsLeft;
                const canHint = hintsLeft === null || hintsLeft > 0;
                app.innerHTML = `${head}
          <div class="row"><strong>Episode ${r.index + 1} of ${v.episodeCount}</strong><span id="timer" class="timer">${timerText(r.deadline, r.pausedAt)}</span></div>
          ${r.episode.intro ? `<p>${esc(r.episode.intro)}</p>` : ''}
          <figure class="clip" id="videoSlot"></figure>
          ${r.episode.hasEra ? `<p>${entry?.eraUsed ? `<span class="pill">Era: ${esc(me.hints?.era ?? 'hint used')}</span>` : `<button class="chip" id="era" ${canHint ? '' : 'disabled'}>Era hint (−25%)</button>`}</p>` : ''}
          ${r.episode.hasCompetition ? `<p>${entry?.competitionUsed ? `<span class="pill">Competition: ${esc(me.hints?.competition ?? 'hint used')}</span>` : `<button class="chip" id="competitionHint" ${canHint ? '' : 'disabled'}>Competition hint (−25% on team questions)</button>`}</p>` : ''}
          ${r.episode.hasGlimpse ? (entry?.extraSecondUsed
                    ? (media?.glimpse ? `<figure class="clip glimpse"><video id="glimpse" src="${esc(media.glimpse)}" controls loop muted playsinline autoplay aria-label="Extra second, unredacted"></video><figcaption>Extra second, unredacted</figcaption></figure>` : '')
                    : `<p><button class="chip" id="extraSecond" ${canHint ? '' : 'disabled'}>Extra second (−40% on every question)</button></p>`) : ''}
          ${hintsLeft !== null ? `<p><small>${hintsLeft} hint${hintsLeft === 1 ? '' : 's'} left this game.</small></p>` : ''}
          ${r.episode.questions.map((q, i) => `<fieldset class="question" id="card-${esc(q.id)}"><legend><span class="num">${i + 1}</span>${esc(q.prompt)}</legend>
            <div class="meta"><span class="level level-${q.difficulty}">${DIFFICULTY_LABELS[q.difficulty]} · ${BASE_POINTS[q.difficulty]}</span>${q.optional ? '<span class="pill">Bonus</span>' : ''}</div>
            <div class="options">${q.options.map(o => {
                    const gone = removed[q.id]?.includes(o.id);
                    return `<label class="option ${gone ? 'removed' : ''}"><input type="radio" name="q-${esc(q.id)}" value="${esc(o.id)}" ${gone ? 'disabled' : ''} ${d.answers[q.id]?.optionId === o.id ? 'checked' : ''}>${esc(o.label)}</label>`;
                }).join('')}</div>
            <div class="row tools">
              ${q.allowFiftyFifty === false || removed[q.id] ? '' : `<button class="chip" data-fifty="${esc(q.id)}" ${canHint ? '' : 'disabled'}>50/50 (−50%)</button>`}
              <label class="toggle"><input type="checkbox" data-double="${esc(q.id)}" ${d.answers[q.id]?.double ? 'checked' : ''}> Double or nothing</label>
            </div></fieldset>`).join('')}
          <p id="lockStatus" role="status"></p>
          <button id="lock">Lock in answers</button>`;
                placeVideo(document.getElementById('videoSlot'), media?.redacted, 'Redacted clip');
                app.querySelectorAll('input[type=radio]').forEach(input => {
                    input.onchange = () => { const qid = input.name.slice(2); d.answers[qid] = { ...d.answers[qid], optionId: input.value }; saveDraft(r.episode.id); };
                });
                app.querySelectorAll('[data-double]').forEach(input => {
                    input.onchange = () => { const qid = input.dataset.double; d.answers[qid] = { ...d.answers[qid], double: input.checked }; saveDraft(r.episode.id); };
                });
                app.querySelectorAll('[data-fifty]').forEach(b => { b.onclick = () => send({ type: 'hint', request: { type: 'fiftyFifty', questionId: b.dataset.fifty } }); });
                const era = document.getElementById('era');
                if (era)
                    era.onclick = () => send({ type: 'hint', request: { type: 'era' } });
                const competition = document.getElementById('competitionHint');
                if (competition)
                    competition.onclick = () => send({ type: 'hint', request: { type: 'competition' } });
                const extra = document.getElementById('extraSecond');
                if (extra)
                    extra.onclick = () => send({ type: 'hint', request: { type: 'extraSecond' } });
                document.getElementById('lock').onclick = () => {
                    const missing = r.episode.questions.filter(q => !q.optional && !d.answers[q.id]?.optionId).map((_, i) => i + 1);
                    if (missing.length) {
                        document.getElementById('lockStatus').textContent = `Answer question${missing.length > 1 ? 's' : ''} ${missing.join(', ')} first.`;
                        return;
                    }
                    send({ type: 'lock', answers: d.answers });
                };
            }
        }
        else if (v.phase === 'reveal' && r?.reveal) {
            const o = r.reveal.outcomes[me.id];
            const pub = v.rules.pub;
            app.innerHTML = `${head}
        <section><p class="lead">${o ? `<span class="points small">${o.total >= 0 ? '+' : ''}${o.total} pts</span>${o.result.perfect ? ' Perfect episode!' : ''}${o.speedBonus ? ` Includes ${o.speedBonus} speed bonus.` : ''}` : 'You sat this one out.'}</p>
          ${o?.eliminated ? '<p class="warn">Nothing right this time: you are out.</p>' : ''}
          <p>You are ${rank} of ${v.players.length}.</p></section>
        ${pub && player?.owes ? `<div class="sips"><p>Drink ${esc(sip(v.rules, player.owes))}.</p><div class="row"><button id="drink">Done</button><button id="skip" class="secondary">Skip for ${pub.skipCost * player.owes} pts</button></div></div>` : ''}
        ${pub && o?.gives ? `<div class="sips"><p>Perfect! Hand out ${esc(sip(v.rules, o.gives))}.</p></div>` : ''}
        <figure class="clip" id="videoSlot"></figure>
        <p>${esc(r.reveal.text)}</p>
        ${r.episode.questions.map(q => {
                const mine = me.entry?.answers?.[q.id]?.optionId;
                const team = o?.teamAnswers?.[q.id]?.optionId;
                const right = r.reveal.correct[q.id];
                const label = (id) => q.options.find(x => x.id === id)?.label ?? '';
                const said = o?.teamAnswers ? (team ? `${team === right ? '✓' : '✗'} Your team said ${esc(label(team))}${mine && mine !== team ? ` (you said ${esc(label(mine))})` : ''}.` : 'Your team did not answer.')
                    : mine ? `${mine === right ? '✓' : '✗'} You said ${esc(label(mine))}.` : 'Not answered.';
                const reported = me.reports?.[q.id];
                const reportBox = reported
                    ? `<p><small role="status">Reported: ${esc(REPORT_LABELS[reported].toLowerCase())}. Thanks.</small></p>`
                    : `<label class="small report">Something off? <select data-report="${esc(q.id)}"><option value="">Report this question…</option>${REPORT_REASONS.map(x => `<option value="${x}">${REPORT_LABELS[x]}</option>`).join('')}</select></label>`;
                return `<div class="question"><strong>${esc(q.prompt)}</strong><p>${said} Answer: <strong>${esc(label(right))}</strong></p>${reportBox}</div>`;
            }).join('')}
        <p><small>The host moves on to the next episode.</small></p>`;
            placeVideo(document.getElementById('videoSlot'), media?.original, 'Original clip');
            app.querySelectorAll('[data-report]').forEach(select => {
                select.onchange = () => { if (select.value)
                    send({ type: 'report', questionId: select.dataset.report, reason: select.value }); };
            });
            const drink = document.getElementById('drink');
            if (drink)
                drink.onclick = () => send({ type: 'sips', skip: false });
            const skip = document.getElementById('skip');
            if (skip)
                skip.onclick = () => send({ type: 'sips', skip: true });
        }
        else if (v.phase === 'final') {
            const teamRank = myTeam ? v.teams.indexOf(myTeam) + 1 : 0;
            app.innerHTML = `${head}<h1 tabindex="-1">Final whistle</h1><p class="lead">${myTeam ? `Team ${esc(myTeam.name)} finished ${teamRank} of ${v.teams.length} with ${myTeam.score} points.` : `You finished ${rank} of ${v.players.length} with ${player?.score ?? 0} points.`}</p>${board(v, { you: me.id })}
        <p><a href="/quiz/party">Host or join another room</a></p>`;
        }
    };
    if (token) {
        hello = { type: 'hello', role: 'player', token };
        app.innerHTML = '<p>Rejoining…</p>';
        connect();
    }
    else
        joinForm();
}
// ---------- Start ----------
wireShell(() => !!latest && latest.view.phase !== 'final' && latest.view.phase !== 'lobby', 'Reloading reconnects you to the room; your score is kept.');
const hostToken = code ? localStorage.getItem(hostKey(code)) : null;
if (!code)
    void setup();
else if (params.get('host') === '1' && hostToken)
    hostScreen(hostToken);
else
    phone();
