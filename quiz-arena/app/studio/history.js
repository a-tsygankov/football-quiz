// The upload log of Clip Studio: what each save or upload did with every clip, in words the
// Export tab can show. No page access here, so the tests run it as it is; panel.ts stores and draws it.
import { isOnline } from '../authoring.js';
const RUNS_KEPT = 50;
/** Puts a run on top of the log, or replaces its earlier state. */
export function keepRun(log, run) {
    return [run, ...log.filter(r => r.id !== run.id)].sort((a, b) => b.at - a.at).slice(0, RUNS_KEPT);
}
/** Reads a stored log; whatever is not a run is dropped. */
export function parseLog(text) {
    try {
        const list = JSON.parse(text || '[]');
        return Array.isArray(list) ? list.filter(r => r && typeof r.id === 'string' && typeof r.at === 'number' && r.pack && Array.isArray(r.clips)) : [];
    }
    catch {
        return [];
    }
}
export function setClip(run, clip, change) {
    const row = run.clips.find(c => c.clip === clip);
    if (row)
        Object.assign(row, change);
}
/** The upload of the saved clips begins. */
export function startSending(run) {
    for (const c of run.clips)
        if (c.state === 'saved')
            c.state = 'sending';
}
/** Takes over what the quiz app says is online now. saved: where the pack's clips are cut from. */
export function finishUpload(run, result, saved = []) {
    const online = new Map(result.episodes.map(e => [e.id, e]));
    for (const c of run.clips) {
        if (c.state !== 'sending')
            continue;
        const e = online.get(c.id);
        if (e)
            Object.assign(c, { state: 'online', version: e.version, changed: e.changed });
        else
            Object.assign(c, { state: 'failed', reason: 'The quiz app did not list this clip after the upload. Upload again; if it stays missing, save the clip once more first.' });
    }
    for (const e of result.episodes) {
        if (e.changed && !run.clips.some(c => c.id === e.id && c.state === 'online'))
            run.clips.push({ ...saved.find(c => c.id === e.id), id: e.id, state: 'online', version: e.version, changed: true, along: true });
    }
    run.online = result.episodes.length;
    run.url = result.url;
    run.state = run.clips.some(c => c.state === 'failed') ? 'failed' : 'done';
}
/** The run stopped: the clip being rendered failed, saved ones stay saved, the rest never began. */
export function failRun(run, error) {
    for (const c of run.clips) {
        if (c.state === 'rendering')
            Object.assign(c, { state: 'failed', reason: error });
        else if (c.state === 'sending')
            c.state = 'saved';
    }
    run.state = 'failed';
    run.error = error;
}
const clips = (n) => `${n} clip${n === 1 ? '' : 's'}`;
/** One line about the whole run. `live` says that this page is still working on it. */
export function runOutcome(run, live) {
    const count = (...states) => run.clips.filter(c => states.includes(c.state)).length;
    const title = run.pack.title, upload = run.kind === 'upload', left = count('left-out');
    if (run.state === 'running') {
        if (!live)
            return { outcome: 'unfinished', text: `${upload ? 'Upload' : 'Save'} to ${title} did not finish: the page was closed, or another tab is still at it. Upload again if no other tab is open` };
        const saved = count('saved', 'sending'), all = run.clips.length - left;
        return { outcome: 'running', text: count('sending') ? `Uploading ${clips(all)} to ${title}…` : `Saving to ${title}: ${saved} of ${clips(all)} done` };
    }
    if (run.state === 'failed') {
        const saved = count('saved');
        return { outcome: 'failed', text: `${upload ? 'Upload' : 'Save'} to ${title} failed${saved ? `. ${clips(saved)} saved${upload ? ', not uploaded' : ''}` : ''}` };
    }
    const done = upload ? run.clips.filter(c => c.state === 'online').length : count('saved');
    return { outcome: left ? 'partial' : 'done', text: `${upload ? 'Uploaded' : 'Saved'} ${clips(done)} to ${title}${left ? `. ${left} left out` : ''}` };
}
/** What happened to one clip of a run. */
export function clipOutcome(run, c, live) {
    switch (c.state) {
        case 'online': return `Online, version ${c.version}${c.changed ? '' : ', unchanged'}${c.along ? '. Saved earlier, went along with the pack' : ''}`;
        case 'failed': return `Failed: ${c.reason ?? run.error ?? 'no reason given'}`;
        case 'left-out': return `Left out: ${c.reason ?? 'not ready'}`;
        case 'saved': return run.kind === 'save' ? 'Saved' : live ? 'Saved, waiting for the upload' : 'Saved, not uploaded';
        case 'sending': return live ? 'Uploading…' : 'Saved, upload not confirmed';
        case 'rendering': return live ? 'Rendering…' : 'Not finished';
        case 'waiting': return live ? 'Waiting' : 'Not started';
    }
}
/** Where a saved clip of a pack stands: online as saved, changed since its upload, or never uploaded. */
export function packClipStatus(studio, id) {
    const version = studio?.published?.episodes?.[id];
    if (isOnline(studio, id))
        return { state: 'online', version };
    if (!studio?.episodes[id]?.savedAt)
        return version === undefined ? { state: 'unknown' } : { state: 'online', version };
    return version === undefined ? { state: 'saved' } : { state: 'changed', version };
}
