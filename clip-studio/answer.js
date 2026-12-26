/* Quiz questions: the two previews. The question clip plays in the editor's own player with the
   filter and masks; the answer video plays beside it, unfiltered, from the same source or from a
   file chosen for the answer. The quiz panel keeps each clip's answer range and that file's name
   (clipStudio.answer); this file shows and edits them, and holds the opened files. */
const answer = (() => {
  const video = $("answerVideo");
  /** The answer's first and last frame, and those the scrub reaches: the whole source while a range is chosen. */
  let range = null,
    view = null;
  let key = ""; // the clip and view the player was last set up for
  let target = null; // the frame a running seek goes to
  let last = null; // the frame playback stops at
  let watching = 0;
  /** Chosen parts by clip and kind ("range" or "upload"), so switching back and forth does not lose one. */
  const kept = new Map();
  /** Files opened for answers, by name. A page cannot reopen a file, so a reload empties this. */
  const files = new Map();
  let fileError = ""; // why the last chosen file could not be opened
  /** What the answer plays from: its file, null while that is not open, else the editor's source. */
  let from = null;
  const answerSource = (chosen) =>
    chosen?.file ? (files.get(chosen.file) ?? null) : { url: $("video").src, fps, duration, frames: frameCount };
  const rate = () => from?.fps ?? fps;

  const clock = (t) => Math.floor(t / 60) + ":" + (t % 60).toFixed(2).padStart(5, "0");
  const current = () => target ?? Math.floor(video.currentTime * rate() + 1e-6);
  const inside = (n) => Math.max(view[0], Math.min(view[1], n));
  const short = (n, perSecond) => clock(n / perSecond).slice(0, -1);
  const seconds = (n) => Number((n / rate()).toFixed(3));

  function seek(n) {
    if (!view || !from) return;
    video.pause();
    target = inside(n);
    video.currentTime = Math.min(from.duration - 0.000001, (target + 0.1) / from.fps);
    position();
  }
  const position = () => answerBar.show();
  function watch() {
    cancelAnimationFrame(watching);
    if (video.paused || !view) return;
    if (current() >= last) return seek(last);
    position();
    watching = requestAnimationFrame(watch);
  }
  function play(first, to) {
    last = to;
    if (first !== null) seek(first);
    video.play().catch(() => {});
  }

  /** The controls on a picture: play, time, sound, full screen and a seek line over its frames. */
  function playerBar(id, player, { frames, at, go, toggle, perSecond }) {
    const line = $(id + "Seek");
    const sound = () => $(id + "Mute").querySelector("use").setAttribute("href", player.muted ? "#i-mute" : "#i-sound");
    const box = player.parentElement;
    $(id + "Toggle").onclick = toggle;
    line.oninput = () => go(Number(line.value));
    $(id + "Mute").onclick = () => (player.muted = !player.muted);
    player.addEventListener("volumechange", sound);
    // An iPhone can only show the video itself full screen, not the filtered picture.
    $(id + "Full").hidden = !box.requestFullscreen && !player.webkitEnterFullscreen;
    $(id + "Full").onclick = () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (box.requestFullscreen) box.requestFullscreen().catch(() => {});
      else player.webkitEnterFullscreen();
    };
    for (const event of ["play", "pause"])
      player.addEventListener(event, () => {
        setPlaying($(id + "Toggle"), event === "play");
        box.classList.toggle("playing", event === "play");
      });
    sound();
    return {
      show() {
        const range = frames();
        $(id + "Bar").classList.toggle("empty", !range);
        if (!range) return;
        const n = Math.max(range[0], Math.min(range[1], at()));
        line.min = range[0];
        line.max = range[1];
        line.value = n;
        line.style.setProperty("--done", (100 * (n - range[0])) / Math.max(1, range[1] - range[0]) + "%");
        $(id + "Time").textContent = short(n, perSecond()) + " / " + short(range[1] + 1, perSecond());
      },
    };
  }
  const answerBar = playerBar("answer", video, {
    frames: () => view,
    perSecond: rate,
    at: current,
    go: seek,
    toggle: () => {
      if (!view) return;
      if (!video.paused) return video.pause();
      play(current() >= view[1] || current() < view[0] ? view[0] : null, view[1]);
    },
  });
  /** In Quiz questions the picture's controls cover the clip, elsewhere the whole source. */
  const questionFrames = () => {
    const clip = stage === "quiz" && timeline.activeEpisode();
    if (!source || !frameCount) return null;
    return clip ? [Math.round(clip.start * fps), Math.max(Math.round(clip.start * fps), Math.round(clip.end * fps) - 1)] : [0, frameCount - 1];
  };
  const shown = () => Math.round(frameTime() * fps);
  const questionBar = playerBar("player", $("video"), {
    frames: questionFrames,
    perSecond: () => fps,
    at: shown,
    go: (n) => {
      seekTo(n);
      centerFine();
    },
    toggle: () => {
      const frames = questionFrames();
      if (!frames || busy) return;
      if (!$("video").paused) return $("video").pause();
      if (stage === "quiz") timeline.playActive(shown() >= frames[0] && shown() < frames[1]);
      else $("video").play().catch(() => {});
    },
  });
  for (const event of ["timeupdate", "seeking", "seeked", "loadedmetadata"]) $("video").addEventListener(event, questionBar.show);

  /** Shows the crop: the reveal is cropped like the question clip, unless it is another file. */
  function cropView() {
    if (!video.videoWidth || !video.clientWidth) return;
    const [l, t, r, b] = from?.id ? [0, 0, 0, 0] : crop(),
      scale = Math.min(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight),
      w = video.videoWidth * scale,
      h = video.videoHeight * scale,
      dx = (video.clientWidth - w) / 2,
      dy = (video.clientHeight - h) / 2;
    video.style.clipPath =
      "inset(" + [dy + (h * t) / 100, dx + (w * r) / 100, dy + (h * b) / 100, dx + (w * l) / 100].map((n) => n + "px").join(" ") + ")";
  }

  /** What the question preview shows, and what only the rendered clip has. */
  async function describeQuestion() {
    const look = await lookReady,
      name = $("filter").selectedOptions[0].textContent,
      captions = $("filter").value === "night" && $("hideCaptions").checked;
    $("questionNote").textContent =
      !look || look.failed
        ? "Source picture: this browser cannot preview filters. The saved clip uses " + name + " and the masks."
        : !lookOn
          ? "Source picture: the filter preview is off. The saved clip uses " + name + " and the masks."
          : name + " and masks shown." + (captions ? " Captions are hidden only in the saved clip." : "");
  }

  function sync() {
    const clip = source && timeline.activeEpisode(),
      quiz = window.clipStudio?.answer;
    const open = stage === "quiz" && !!clip && !!quiz;
    questionBar.show();
    $("clipPickLabel").hidden = !source || !segments.length;
    $("clipPick").value = clip ? clip.id : "";
    $("questionCard").classList.toggle("no-clip", !open);
    $("answerPane").hidden = !open;
    if (!open) {
      video.pause();
      return;
    }
    $("questionRange").textContent = clock(clip.start) + "–" + clock(clip.end) + " (" + (clip.end - clip.start).toFixed(2) + " s)";
    describeQuestion();

    const chosen = quiz.chosen(),
      { start, end } = quiz.range(),
      problem = quiz.problem(),
      told = fileError || problem;
    from = answerSource(chosen);
    $(chosen?.file ? "answerUpload" : chosen ? "answerOther" : "answerSame").checked = true;
    $("answerFileRow").hidden = !chosen?.file;
    $("answerFileName").textContent = chosen?.file ?? "";
    $("answerPick").textContent = from ? "Replace file" : "Choose file";
    for (const id of ["answerSame", "answerOther", "answerUpload", "answerPick"]) $(id).disabled = busy;
    for (const id of ["answerBackSec", "answerBackTenth", "answerBackFrame", "answerNextFrame", "answerNextTenth", "answerNextSec", "answerSetStart", "answerSetEnd"])
      $(id).disabled = !from;
    $("answerProblem").textContent = told ?? "";
    $("answerProblem").hidden = !told;
    $("answerPlay").disabled = !!problem;
    $("answerRange").textContent = chosen && problem ? "" : clock(start) + "–" + clock(end) + " (" + (end - start).toFixed(2) + " s)";
    $("answerLength").textContent = problem ? "–" : (end - start).toFixed(2) + " s";
    for (const [id, value] of [["answerStart", start], ["answerEnd", end]]) {
      // Not while it is being typed in: "5." would lose its point.
      if (document.activeElement !== $(id)) $(id).value = Number.isFinite(value) ? Number(value.toFixed(3)) : "";
      $(id).setAttribute("aria-invalid", String(!!problem));
    }
    if (!from) {
      // The file is not open: its times stay, but there is no picture.
      video.pause();
      video.removeAttribute("src");
      video.load();
      range = view = null;
      key = "";
      $("answerPlay").disabled = true;
      return position();
    }
    const all = Math.max(0, from.frames - 1);
    if (!problem || !chosen) {
      const first = Math.min(all, Math.round(start * from.fps));
      range = [first, Math.max(first, Math.min(all, Math.round(end * from.fps) - 1))];
    }
    view = chosen ? [0, all] : range;
    if (from.url && video.src !== new URL(from.url, location.href).href) {
      target = null;
      video.src = from.url;
    }
    const now = [clip.id, from.id ?? "", ...view].join();
    if (now !== key && video.readyState) seek((range ?? view)[0]);
    key = now;
    cropView();
    position();
  }

  // Plays what players will see: the answer, from the picture shown now if that is part of it.
  $("answerPlay").onclick = () => {
    if (!video.paused) return video.pause();
    if (range) play(current() >= range[1] || current() < range[0] ? range[0] : null, range[1]);
  };
  for (const [id, step] of [
    ["answerBackSec", () => -Math.round(rate())],
    ["answerBackTenth", () => -tenthOf(rate())],
    ["answerBackFrame", () => -1],
    ["answerNextFrame", () => 1],
    ["answerNextTenth", () => tenthOf(rate())],
    ["answerNextSec", () => Math.round(rate())],
  ])
    $(id).onclick = () => seek(current() + step());

  function choose(next) {
    const clip = timeline.activeEpisode();
    if (!clip) return;
    fileError = "";
    for (const part of [window.clipStudio.answer.chosen(), next]) if (part) kept.set(clip.id + (part.file ? "|upload" : "|range"), part);
    window.clipStudio.answer.choose(next);
  }
  /** Lets the designer choose a file; until one opens, the answer stays what it was. */
  function pick() {
    fileError = "";
    $("answerFile").value = "";
    $("answerFile").click();
    sync();
  }
  async function openFile(file) {
    const clip = timeline.activeEpisode();
    if (!clip || busy) return;
    const chosen = window.clipStudio.answer.chosen();
    fileError = "";
    setBusy(true);
    try {
      const opened = await importAnswer(file),
        name = opened.title || "answer",
        old = files.get(name);
      files.set(name, { id: opened.id, url: opened.url || "media/" + opened.id, fps: opened.fps, duration: opened.duration, frames: opened.frames });
      // The same file again, after a reload for example, keeps its times.
      const again = [chosen, kept.get(clip.id + "|upload")].find((a) => a?.file === name && a.end <= opened.duration + 0.001);
      choose(again ?? { file: name, start: 0, end: Number(Math.min(opened.duration, 60).toFixed(3)) });
      if (old) closeVideo(old.id);
    } catch (e) {
      fileError = e.message;
    } finally {
      setBusy(false);
    }
  }
  /** Another video was opened in the editor: its clips and their files are gone. */
  function closeFiles() {
    for (const { id } of files.values()) closeVideo(id);
    files.clear();
    kept.clear();
    fileError = "";
  }
  for (const kind of ["Same", "Other", "Upload"])
    $("answer" + kind).onchange = () => {
      const clip = timeline.activeEpisode(),
        quiz = window.clipStudio.answer;
      if (!clip) return;
      if (kind === "Same") return choose(null);
      if (kind === "Upload") {
        const before = kept.get(clip.id + "|upload");
        return before ? choose(before) : pick();
      }
      const before = kept.get(clip.id + "|range");
      if (before) return choose(before);
      // Starts from what "Same clip" shows, on whole frames.
      if (quiz.chosen()) choose(null);
      const { start, end } = quiz.range();
      choose({ start: seconds(Math.round(start * fps)), end: Math.min(duration, seconds(Math.round(end * fps))) });
    };
  $("answerSetStart").onclick = () => choose({ ...window.clipStudio.answer.range(), start: seconds(current()) });
  $("answerSetEnd").onclick = () => choose({ ...window.clipStudio.answer.range(), end: Math.min(from.duration, seconds(current() + 1)) });
  for (const [id, side] of [["answerStart", "start"], ["answerEnd", "end"]]) {
    $(id).oninput = () => choose({ ...window.clipStudio.answer.range(), [side]: $(id).value === "" ? null : Number($(id).value) });
    $(id).onblur = sync;
  }

  $("answerPick").onclick = pick;
  $("answerFile").onchange = () => {
    if ($("answerFile").files[0]) openFile($("answerFile").files[0]);
  };

  video.addEventListener("loadedmetadata", () => {
    $("answerError").hidden = true;
    if (view) seek((range ?? view)[0]);
    cropView();
  });
  video.addEventListener("seeked", () => {
    target = null;
    position();
  });
  video.addEventListener("play", () => {
    setPlaying($("answerPlay"), true);
    watch();
  });
  video.addEventListener("pause", () => setPlaying($("answerPlay"), false));
  video.addEventListener("error", () => {
    if (video.getAttribute("src")) $("answerError").hidden = false;
  });
  new ResizeObserver(cropView).observe(video);

  // clipstudio:masks follows every change to a clip's quiz draft, its answer range included.
  for (const event of ["clipstudio:change", "clipstudio:stage", "clipstudio:masks"]) document.addEventListener(event, sync);
  return { sync, files, closeFiles };
})();
