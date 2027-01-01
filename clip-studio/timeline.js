/* Source ranges use frame-aligned seconds. Export selection is independent of the active episode. */
const timeline = (() => {
  let active = null;
  let preview = null;
  let previewAnimation = 0;
  let drag = null;
  let magnified = false;
  let viewStart = 0;
  let viewLength = 0;
  let history = [];
  const video = $('video');
  const lane = $('lane');
  const frame = time => Math.round(time * fps);
  const timeOf = n => Math.min(duration, n / fps);
  const windowLength = () => Math.max(magnified ? viewLength : duration, 1 / fps);
  const within = (n, low, high) => Math.max(low, Math.min(high, n));
  const episodeName = i => 'Clip ' + String(i + 1).padStart(2, '0');

  function clockLabel(time, precision = 2) {
    const ticks = Math.round(time * 10 ** precision);
    const seconds = ticks / 10 ** precision;
    return Math.floor(seconds / 60) + ':' + (seconds % 60).toFixed(precision).padStart(precision ? precision + 3 : 2, '0');
  }

  function feedback(message, error = false) {
    $('timelineStatus').hidden = !message;
    $('timelineStatus').textContent = message;
    $('timelineStatus').dataset.error = String(error);
  }

  function snapshot() {
    return {
      parts: segments.map(s => item(s.start, s.end, s.transition, s.id)),
      included: segments.map(s => selected.has(s)),
      activeIndex: segments.indexOf(active),
      marks: [$('start').value, $('end').value],
    };
  }

  function remember(state = snapshot()) {
    history.push(state);
    if (history.length > 100) history.shift();
  }

  function stopPreview(pause = false) {
    if (preview && pause) video.pause();
    preview = null;
    cancelAnimationFrame(previewAnimation);
  }

  function marks(seg) {
    if (!seg) return;
    $('start').value = seg.start.toFixed(3);
    $('end').value = seg.end.toFixed(3);
    syncMarks();
  }

  function restore(state) {
    segments = state.parts;
    selected = new Set(segments.filter((_, i) => state.included[i]));
    active = segments[state.activeIndex] || null;
    [$('start').value, $('end').value] = state.marks;
    syncMarks();
    render();
  }

  function undo() {
    if (busy || !history.length) return;
    stopPreview(true);
    restore(history.pop());
    feedback('Timeline edit undone.');
  }

  function setActive(seg, seek = true) {
    active = seg;
    marks(seg);
    announce();
    saveClips();
    const i = segments.indexOf(seg);
    for (const row of document.querySelectorAll('#segments .episode-row, #track .episode-range')) {
      const current = Number(row.dataset.index) === i;
      row.classList.toggle('active', current);
      row.querySelector('.episode-select, .range-select')?.setAttribute('aria-pressed', String(current));
    }
    if (seek) {
      stopPreview(true);
      seekTo(frame(seg.start));
      centerFine();
    }
  }

  function finishEdit(seg, message) {
    stopPreview(true);
    active = seg;
    marks(active);
    selected = new Set(segments.filter(s => selected.has(s)));
    render();
    feedback(message);
  }

  function inputRange() {
    if (busy || !source) return null;
    const r = range();
    if (!r || !$('start').value || !$('end').value || frame(r[1]) <= frame(r[0])) {
      feedback('Choose at least one frame within the source.', true);
      return null;
    }
    return r;
  }

  function replaceAll(bounds) {
    if (!bounds || busy || !source) return;
    remember();
    // Narrowing or widening the active episode is a trim: it keeps its quiz draft.
    const same = active && active.start < bounds[1] && active.end > bounds[0];
    const seg = item(...bounds, undefined, same ? active.id : undefined);
    segments = [seg];
    selected = new Set(segments);
    finishEdit(seg, 'Kept ' + episodeName(0) + '.');
  }

  function add() {
    const r = inputRange();
    if (!r) return;
    if (segments.some(s => frame(r[0]) < frame(s.end) && frame(r[1]) > frame(s.start))) {
      feedback('This range overlaps a kept clip. Adjust the start or end.', true);
      return;
    }
    if (segments.length >= 20) return feedback('You can keep up to 20 clips. Delete one first.', true);
    remember();
    const seg = item(...r);
    segments.push(seg);
    segments.sort((a, b) => a.start - b.start);
    selected.add(seg);
    finishEdit(seg, 'Added ' + episodeName(segments.indexOf(seg)) + '.');
  }

  function cut() {
    const r = inputRange();
    if (!r) return;
    const parts = [];
    const included = new Set();
    let nextActive = null;
    let changed = false;
    for (const seg of segments) {
      let pieces = [seg];
      if (frame(r[0]) < frame(seg.end) && frame(r[1]) > frame(seg.start)) {
        changed = true;
        pieces = [];
        if (frame(seg.start) < frame(r[0])) pieces.push(item(seg.start, r[0], seg.transition, seg.id));
        if (frame(seg.end) > frame(r[1])) pieces.push(pieces.length ? item(r[1], seg.end) : item(r[1], seg.end, seg.transition, seg.id));
      }
      parts.push(...pieces);
      if (selected.has(seg)) pieces.forEach(piece => included.add(piece));
      if (active === seg) nextActive = pieces[0] || null;
    }
    if (!changed) return feedback('No kept clip intersects this range.', true);
    if (parts.length > 20) return feedback('This cut would create more than 20 clips.', true);
    remember();
    segments = parts;
    selected = included;
    finishEdit(nextActive, 'Removed the marked range.');
  }

  function remove(seg) {
    if (busy) return;
    remember();
    const i = segments.indexOf(seg);
    segments.splice(i, 1);
    finishEdit(active === seg ? (segments[Math.min(i, segments.length - 1)] || null) : active, 'Deleted ' + episodeName(i) + '.');
    const rows = $('segments').querySelectorAll('.episode-select');
    (rows[Math.min(i, rows.length - 1)] || $('addClip')).focus();
  }

  /** Plays a clip to its end: from its start, or from the picture shown now. */
  function play(seg, here = false) {
    if (busy || !source) return;
    if (!here) setActive(seg);
    preview = seg;
    const monitor = () => {
      if (preview !== seg) return;
      if (video.currentTime >= seg.end - 0.002) {
        stopPreview(true);
        seekTo(frame(seg.end) - 1);
        return;
      }
      previewAnimation = requestAnimationFrame(monitor);
    };
    video.play().then(() => {
      if (preview === seg) monitor();
    }).catch(error => {
      if (preview !== seg) return;
      stopPreview();
      if (error.name !== 'AbortError') feedback('This clip could not be played.', true);
    });
  }

  function button(className, text, label, onClick) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = className;
    el.textContent = text;
    el.title = label;
    el.setAttribute('aria-label', label);
    el.disabled = busy;
    if (onClick) el.onclick = onClick;
    return el;
  }

  function renderList() {
    $('segments').replaceChildren();
    $('exportParts').replaceChildren();
    segments.forEach((seg, i) => {
      const name = episodeName(i);
      const times = clockLabel(seg.start) + ' – ' + clockLabel(seg.end);
      const row = document.createElement('div');
      row.className = 'episode-row' + (active === seg ? ' active' : '');
      row.dataset.index = i;
      const choice = button('episode-select', '', name + ', ' + times, () => setActive(seg));
      choice.setAttribute('aria-pressed', String(active === seg));
      const title = document.createElement('strong');
      title.textContent = name;
      const timing = document.createElement('small');
      timing.textContent = clockLabel(seg.start, 1) + ' – ' + clockLabel(seg.end, 1) + ' (' + (seg.end - seg.start).toFixed(1) + ' s)';
      timing.title = times;
      const badge = document.createElement('span');
      badge.className = 'pill';
      badge.textContent = $('filter').value === 'none' ? 'No filter' : 'Filtered';
      const thumb = document.createElement('span');
      thumb.className = 'episode-thumb';
      thumb.setAttribute('aria-hidden', 'true');
      paintThumbnail(thumb, within(Math.floor((seg.start + seg.end) / (2 * duration) * 16), 0, 15));
      // Quiz questions fills this in: whether the clip is a draft, ready or uploaded.
      const upload = document.createElement('span');
      upload.className = 'pill cloud-pill';
      upload.hidden = true;
      const badges = document.createElement('span');
      badges.className = 'episode-badges';
      badges.append(badge, upload);
      choice.append(thumb, title, timing, badges);
      const player = button('episode-play', '', 'Play ' + name, () => play(seg));
      player.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-play"/></svg>';
      const menu = document.createElement('details');
      menu.className = 'menu';
      const more = document.createElement('summary');
      more.setAttribute('aria-label', 'More for ' + name);
      more.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-more"/></svg>';
      const actions = document.createElement('div');
      actions.append(button('episode-quiz', 'Quiz questions', 'Quiz questions for ' + name, () => { setActive(seg); showStage('quiz'); }),
        button('episode-delete', 'Delete clip', 'Delete ' + name, () => remove(seg)));
      menu.append(more, actions);
      row.append(choice, player, menu);
      $('segments').append(row);

      const part = document.createElement('div');
      part.className = 'export-part';
      const label = document.createElement('label');
      const include = document.createElement('input');
      include.type = 'checkbox';
      include.checked = selected.has(seg);
      include.onchange = () => {
        if (include.checked) selected.add(seg);
        else selected.delete(seg);
        updateSelection();
        saveClips();
      };
      label.append(include, name + ' · ' + times);
      part.append(label);
      if (i > 0) part.append(transitionControls(seg, name));
      const reveal = document.createElement('p');
      reveal.className = 'export-answer';
      reveal.append(document.createElement('span'),
        button('', 'Change', 'Change the answer video of ' + name, () => { setActive(seg); showStage('quiz'); }));
      part.append(reveal);
      // Quiz questions fills this in: whether the clip can go to the quiz app, and what it still needs.
      const cloud = document.createElement('p');
      cloud.className = 'export-cloud';
      cloud.append(document.createElement('span'),
        button('', 'Open questions', 'Open the questions of ' + name, () => { setActive(seg); showStage('quiz'); }));
      part.append(cloud);
      $('exportParts').append(part);
    });
    if (!segments.length) {
      const empty = document.createElement('p');
      empty.className = 'episode-empty';
      empty.textContent = source ? 'Mark a range and choose Keep as clip.' : 'Import footage to create clips.';
      $('segments').append(empty);
    }
  }

  function transitionControls(seg, name) {
    const join = document.createElement('div');
    join.className = 'join';
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Transition into ' + name);
    for (const [value, label] of [['cut', 'Hard cut'], ['dissolve', 'Cross dissolve'], ['dip-black', 'Dip to black'], ['wipe-left', 'Wipe left to right']]) {
      select.add(new Option(label, value));
    }
    select.value = seg.transition.kind;
    const seconds = document.createElement('input');
    seconds.type = 'number';
    seconds.min = '0.1';
    seconds.max = '2';
    seconds.step = '0.1';
    seconds.value = seg.transition.duration || 0.5;
    seconds.setAttribute('aria-label', 'Transition seconds into ' + name);
    seconds.hidden = select.value === 'cut';
    function change() {
      if (!seconds.checkValidity() || !seconds.value) seconds.value = seg.transition.duration || 0.5;
      remember();
      seg.transition = {kind: select.value, duration: select.value === 'cut' ? 0 : Number(seconds.value)};
      seconds.hidden = select.value === 'cut';
      syncBusy();
      updateLength();
      saveClips();
    }
    select.onchange = change;
    seconds.onchange = change;
    join.append(select, seconds);
    return join;
  }
  function paintThumbnail(element, index) {
    const strip = filmstripUrl(source);
    element.style.backgroundImage = strip ? 'url("' + strip + '")' : 'none';
    element.style.backgroundSize = '1600% 100%';
    element.style.backgroundPosition = (100 * index / 15) + '% center';
  }

  function drawScale() {
    const ruler = $('ruler');
    const strip = $('strip');
    ruler.replaceChildren();
    strip.replaceChildren();
    if (!source || !duration) return;
    const span = windowLength();
    const count = lane.clientWidth < 520 ? 4 : 8;
    for (let i = 0; i <= count; i++) {
      const tick = document.createElement('span');
      tick.className = 'ruler-tick';
      tick.style.left = (100 * i / count) + '%';
      tick.textContent = clockLabel(viewStart + span * i / count, span < 12 ? 2 : span < 60 ? 1 : 0);
      ruler.append(tick);
    }
    const first = within(Math.floor(viewStart / duration * 16), 0, 15);
    const last = within(Math.ceil((viewStart + span) / duration * 16) - 1, first, 15);
    for (let i = first; i <= last; i++) {
      const tile = document.createElement('span');
      tile.className = 'film-tile';
      const start = Math.max(viewStart, i * duration / 16);
      const end = Math.min(viewStart + span, (i + 1) * duration / 16);
      tile.style.flex = String(Math.max(0, (end - start) / span));
      paintThumbnail(tile, i);
      strip.append(tile);
    }
  }

  function placeBar(bar, seg) {
    const span = windowLength();
    const start = within((seg.start - viewStart) / span, 0, 1);
    const end = within((seg.end - viewStart) / span, 0, 1);
    bar.style.left = start * 100 + '%';
    bar.style.width = (end - start) * 100 + '%';
    bar.hidden = end <= start;
    bar.querySelector('.start').hidden = seg.start < viewStart - 0.000001;
    bar.querySelector('.end').hidden = seg.end > viewStart + span + 0.000001;
    bar.querySelector('.range-select').title = clockLabel(seg.start) + ' – ' + clockLabel(seg.end);
  }

  function trimFrame(seg, edge, target) {
    const i = segments.indexOf(seg);
    if (edge === 'start') {
      const low = i ? frame(segments[i - 1].end) : 0;
      seg.start = timeOf(within(target, low, frame(seg.end) - 1));
    } else {
      const high = i + 1 < segments.length ? frame(segments[i + 1].start) : frameCount;
      seg.end = timeOf(within(target, frame(seg.start) + 1, high));
    }
    marks(seg);
  }

  function drawTrack() {
    $('track').replaceChildren();
    segments.forEach((seg, i) => {
      const bar = document.createElement('div');
      bar.className = 'episode-range' + (active === seg ? ' active' : '');
      bar.dataset.index = i;
      const name = episodeName(i);
      const select = button('range-select', String(i+1).padStart(2,'0'), 'Select ' + name, () => setActive(seg));
      select.setAttribute('aria-pressed', String(active === seg));
      bar.append(select);
      for (const edge of ['start', 'end']) {
        const handle = button('trim-handle ' + edge, '', 'Trim ' + name + ' ' + edge);
        handle.dataset.edge = edge;
        handle.onkeydown = event => {
          if (busy || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
          event.preventDefault();
          const before = snapshot();
          setActive(seg, false);
          const old = seg[edge];
          const step = event.shiftKey ? Math.round(fps) : 1;
          trimFrame(seg, edge, frame(old) + (event.key === 'ArrowLeft' ? -step : step));
          if (seg[edge] === old) return;
          remember(before);
          seekTo(frame(seg[edge]) - (edge === 'end' ? 1 : 0));
          finishEdit(seg, 'Trimmed ' + name + ' ' + edge + '.');
          $('track').children[i].querySelector('.' + edge).focus();
        };
        bar.append(handle);
      }
      placeBar(bar, seg);
      $('track').append(bar);
    });
  }

  function toggleZoom() {
    if (!source || busy) return;
    magnified = !magnified;
    if (magnified) {
      viewLength = active ? Math.min(duration, Math.max((active.end - active.start) * 1.4, 4 / fps)) : duration / 4;
      const center = active ? (active.start + active.end) / 2 : frameTime();
      viewStart = within(center - windowLength() / 2, 0, Math.max(0, duration - windowLength()));
    } else viewStart = 0;
    showZoom();
  }

  // The slider runs from the whole source (0) to ten frames (100), in equal ratios.
  const closest = () => Math.min(duration, 10 / fps);
  function setZoom(value) {
    if (!source || busy) return;
    const center = frameTime() >= viewStart && frameTime() <= viewStart + windowLength() ? frameTime() : viewStart + windowLength() / 2;
    const at = (center - viewStart) / windowLength();
    magnified = value > 0;
    viewLength = duration * (closest() / duration) ** (Math.min(100, value) / 100);
    viewStart = magnified ? within(center - at * windowLength(), 0, Math.max(0, duration - windowLength())) : 0;
    showZoom();
  }

  function showZoom() {
    const level = magnified && closest() < duration ? 100 * Math.log(windowLength() / duration) / Math.log(closest() / duration) : 0;
    $('zoomRange').value = level;
    $('zoomRange').setAttribute('aria-valuetext', clockLabel(windowLength(), 1) + ' shown');
    $('zoom').setAttribute('aria-pressed', String(magnified));
    $('zoom').textContent = magnified ? 'Fit' : 'Fit clip';
    $('zoom').title = magnified ? 'Show the full timeline' : 'Zoom to the selected clip';
    drawScale();
    drawTrack();
    syncPosition(false);
  }

  function syncPosition(follow = true) {
    const now = source ? frameTime() : 0;
    // Zoomed in, the view moves along with the playhead, but not under a drag.
    if (follow && magnified && !drag && (now < viewStart - 0.000001 || now > viewStart + windowLength() + 0.000001)) {
      viewStart = within(now - windowLength() / 2, 0, Math.max(0, duration - windowLength()));
      drawScale();
      drawTrack();
    }
    const fraction = (now - viewStart) / windowLength();
    $('playhead').hidden = !source || fraction < -0.000001 || fraction > 1.000001;
    $('playhead').style.left = within(fraction, 0, 1) * 100 + '%';
    lane.setAttribute('aria-valuenow', String(frame(now)));
    lane.setAttribute('aria-valuetext', clockLabel(now, 3));
  }

  function syncBusy() {
    const locked = busy || !source;
    $('undo').disabled = locked || !history.length;
    $('quizUndo').disabled = $('undo').disabled;
    for (const id of ['zoom', 'zoomIn', 'zoomOut', 'zoomRange']) $(id).disabled = locked;
    lane.setAttribute('aria-disabled', String(locked));
    lane.tabIndex = locked ? -1 : 0;
    for (const control of document.querySelectorAll('#segments button, #track button, #exportParts input, #exportParts select, #exportParts button')) {
      control.disabled = locked || control.hidden;
    }
    if (busy) stopPreview(true);
  }

  function setDrawer(open) {
    $('drawer').hidden = !open;
    $('episodesToggle').hidden = open;
    $('episodesToggle').setAttribute('aria-expanded', String(open));
  }

  function render() {
    if (!segments.includes(active)) active = null;
    $('episodesToggle').textContent = 'Clips & filters (' + segments.length + ')';
    $('clipCount').textContent = 'Clips (' + segments.length + ')';
    $('clipPick').replaceChildren(...segments.map((seg, i) => new Option(episodeName(i), seg.id)));
    renderList();
    drawTrack();
    drawScale();
    lane.setAttribute('aria-valuemax', String(Math.max(0, frameCount - 1)));
    updateLength();
    updateSelection();
    syncPosition(false);
    syncBusy();
    announce();
    saveClips();
  }

  // The quiz panel follows the active episode through this event.
  function announce() {
    document.dispatchEvent(new CustomEvent('clipstudio:change'));
  }

  function activeEpisode() {
    if (!active || !segments.includes(active)) return null;
    return {id: active.id, index: segments.indexOf(active), name: episodeName(segments.indexOf(active)), start: active.start, end: active.end};
  }

  /** Clips kept earlier for this video. Undo takes them away again. */
  function bringBack(clips, activeId) {
    remember();
    segments = clips.map(c => item(c.start, c.end, c.transition, c.id));
    selected = new Set(segments.filter((_, i) => clips[i].kept));
    active = segments.find(s => s.id === activeId) || null;
    marks(active);
    render();
    feedback('Brought back ' + clips.length + (clips.length === 1 ? ' clip' : ' clips') + ' from last time.');
  }

  /** Selects an earlier clip, adding it when it is no longer on the timeline. Returns why it cannot, or null. */
  function open({id, start, end}) {
    const same = segments.find(s => s.id === id) || segments.find(s => frame(s.start) === frame(start) && frame(s.end) === frame(end));
    if (same) {
      setActive(same);
      return null;
    }
    if (start < 0 || frame(end) > frameCount || frame(end) <= frame(start)) return 'Its times are outside this video. Open the video it was cut from.';
    const other = segments.findIndex(s => frame(start) < frame(s.end) && frame(end) > frame(s.start));
    if (other >= 0) return 'It overlaps ' + episodeName(other) + '. Trim or delete that clip first.';
    if (segments.length >= 20) return 'You can keep up to 20 clips. Delete one first.';
    remember();
    const seg = item(start, end, undefined, id);
    segments.push(seg);
    segments.sort((a, b) => a.start - b.start);
    selected.add(seg);
    finishEdit(seg, 'Added ' + episodeName(segments.indexOf(seg)) + '.');
    seekTo(frame(seg.start));
    return null;
  }

  function reset() {
    history = [];
    active = null;
    drag = null;
    stopPreview(true);
    magnified = false;
    viewStart = 0;
    viewLength = 0;
    $('zoomRange').value = 0;
    $('zoom').setAttribute('aria-pressed', 'false');
    $('zoom').textContent = 'Fit clip';
    feedback('');
  }

  function frameAt(clientX) {
    const box = lane.getBoundingClientRect();
    const fraction = within((clientX - box.left) / Math.max(1, box.width), 0, 1);
    return within(frame(viewStart + fraction * windowLength()), 0, frameCount);
  }

  lane.onpointerdown = event => {
    if (busy || !source || drag || event.button !== 0) return;
    const handle = event.target.closest('.trim-handle');
    const bar = event.target.closest('.episode-range');
    const seg = bar ? segments[Number(bar.dataset.index)] : null;
    drag = {id: event.pointerId, startX: event.clientX, seg, bar, edge: handle?.dataset.edge,
      state: handle ? snapshot() : null, firstFrame: frameAt(event.clientX), moved: false};
    stopPreview(true);
    if (handle) setActive(seg, false);
    if (!seg) seekTo(frameAt(event.clientX));
    // Capturing on the original button preserves its ordinary click and keyboard behavior.
    event.target.setPointerCapture(event.pointerId);
  };

  lane.onpointermove = event => {
    if (!drag || event.pointerId !== drag.id || busy) return;
    if (Math.abs(event.clientX - drag.startX) > 2) drag.moved = true;
    if (!drag.moved) return;
    const n = frameAt(event.clientX);
    if (drag.edge) {
      const initial = drag.state.parts[Number(drag.bar.dataset.index)];
      trimFrame(drag.seg, drag.edge, frame(initial[drag.edge]) + n - drag.firstFrame);
      placeBar(drag.bar, drag.seg);
      seekTo(frame(drag.seg[drag.edge]) - (drag.edge === 'end' ? 1 : 0));
    } else {
      seekTo(n);
    }
  };

  let ignorePointerClick = false;
  lane.addEventListener('click', event => {
    if (ignorePointerClick && event.detail) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    ignorePointerClick = false;
  }, true);

  function endDrag(event, cancel) {
    if (!drag || event.pointerId !== drag.id) return;
    const done = drag;
    drag = null;
    ignorePointerClick = done.moved;
    if (done.edge && cancel) restore(done.state);
    else if (done.edge && done.moved) {
      const before = done.state.parts[Number(done.bar.dataset.index)];
      if (before[done.edge] !== done.seg[done.edge]) {
        remember(done.state);
        finishEdit(done.seg, 'Trimmed clip ' + done.edge + '.');
      }
    }
    if (done.moved || !done.seg) centerFine();
  }
  lane.onpointerup = event => endDrag(event, false);
  lane.onpointercancel = event => endDrag(event, true);
  lane.onlostpointercapture = event => endDrag(event, true);
  lane.onkeydown = event => {
    if (event.target !== lane || busy || !source) return;
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? Math.round(fps) : 1;
    const n = event.key === 'Home' ? 0 : event.key === 'End' ? frameCount - 1
      : frame(frameTime()) + (event.key === 'ArrowLeft' ? -step : step);
    seekTo(n);
    centerFine();
  };

  video.addEventListener('pause', () => { if (video.paused) stopPreview(); });
  video.addEventListener('ended', () => stopPreview());
  lane.setAttribute('role', 'slider');
  lane.setAttribute('aria-valuemin', '0');
  lane.setAttribute('aria-label', 'Timeline playhead');
  $('whole').onclick = () => replaceAll([0, duration]);
  $('replace').onclick = () => replaceAll(inputRange());
  $('add').onclick = $('addClip').onclick = add;
  $('cut').onclick = cut;
  $('undo').onclick = $('quizUndo').onclick = undo;
  $('zoom').onclick = toggleZoom;
  $('zoomRange').oninput = () => setZoom(Number($('zoomRange').value));
  $('zoomIn').onclick = () => setZoom(Number($('zoomRange').value) + 10);
  $('zoomOut').onclick = () => setZoom(Math.max(0, Number($('zoomRange').value) - 10));
  for (const [id, open] of [['episodesToggle', true], ['drawerClose', false]]) $(id).onclick = () => {
    setDrawer(open);
    preference('clip-studio-sidebar', open ? 'open' : 'hidden');
    $(open ? 'drawerClose' : 'episodesToggle').focus();
  };
  $('clipPick').onchange = () => setActive(segments.find(s => s.id === $('clipPick').value));
  // Menus close when something in them is chosen, or on a click elsewhere.
  document.addEventListener('click', event => {
    for (const menu of document.querySelectorAll('details.menu[open]'))
      if (!menu.contains(event.target) || event.target.closest('button')) menu.open = false;
  });
  $('episodesToggle').setAttribute('aria-controls', 'drawer');
  // The sidebar starts open where there is room beside the picture, or as it was left.
  setDrawer(preference('clip-studio-sidebar') ? preference('clip-studio-sidebar') === 'open' && innerWidth > 650 : innerWidth >= 1100);
  return {render, reset, bringBack, open, playActive: here => active && play(active, here), syncPosition, syncBusy, activeEpisode};
})();

function renderSegments() { timeline.render(); }
function resetTimeline() { timeline.reset(); }
function syncTimelinePosition() { timeline.syncPosition(); }
function syncTimelineBusy() { timeline.syncBusy(); }
