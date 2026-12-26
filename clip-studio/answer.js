/* Quiz questions: the two previews. The question clip plays in the editor's own player with the
   filter and masks; the answer video plays beside it from the same source, unfiltered. The quiz
   panel keeps each clip's answer range (clipStudio.answer); this file shows and edits it. */
const answer = (() => {
  const video = $("answerVideo"),
    scrub = $("answerScrub");
  /** The answer's first and last frame, and those the scrub reaches: the whole source while a range is chosen. */
  let range = null,
    view = null;
  let key = ""; // the clip and view the player was last set up for
  let target = null; // the frame a running seek goes to
  let last = null; // the frame playback stops at
  let watching = 0;
  /** Chosen ranges by clip, so switching back and forth does not lose one. */
  const kept = new Map();

  const clock = (t) => Math.floor(t / 60) + ":" + (t % 60).toFixed(2).padStart(5, "0");
  const current = () => target ?? Math.floor(video.currentTime * fps + 1e-6);
  const inside = (n) => Math.max(view[0], Math.min(view[1], n));
  const seconds = (n) => Number((n / fps).toFixed(3));

  function seek(n) {
    if (!view) return;
    video.pause();
    target = inside(n);
    video.currentTime = Math.min(duration - 0.000001, (target + 0.1) / fps);
    position();
  }
  function position() {
    if (!view) return;
    const n = inside(current());
    scrub.value = n;
    $("answerPosition").textContent = clock((n - view[0]) / fps) + " / " + clock((view[1] - view[0] + 1) / fps);
  }
  function watch() {
    cancelAnimationFrame(watching);
    if (video.paused || !view) return;
    if (current() >= last) return seek(last);
    position();
    watching = requestAnimationFrame(watch);
  }
  function play(from, to) {
    last = to;
    if (from !== null) seek(from);
    video.play().catch(() => {});
  }

  /** Shows the crop: the reveal is cropped like the question clip. */
  function cropView() {
    if (!video.videoWidth || !video.clientWidth) return;
    const [l, t, r, b] = crop(),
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
    $("questionHead").hidden = $("answerPane").hidden = !open;
    if (!open) {
      video.pause();
      return;
    }
    $("questionRange").textContent = clip.name + " · " + clock(clip.start) + "–" + clock(clip.end);
    $("questionPlay").disabled = busy;
    describeQuestion();

    const chosen = quiz.chosen(),
      { start, end } = quiz.range(),
      problem = quiz.problem();
    $("answerSource").value = chosen ? "range" : "clip";
    $("answerMarks").hidden = !chosen;
    $("answerProblem").textContent = problem ?? "";
    $("answerProblem").hidden = !problem;
    $("answerPlayRange").disabled = !!problem;
    $("answerRange").textContent = chosen && problem ? "" : clock(start) + "–" + clock(end) + " · " + (end - start).toFixed(2) + " s · no filter or masks";
    for (const [id, value] of [["answerStart", start], ["answerEnd", end]]) {
      // Not while it is being typed in: "5." would lose its point.
      if (document.activeElement !== $(id)) $(id).value = Number.isFinite(value) ? Number(value.toFixed(3)) : "";
      $(id).setAttribute("aria-invalid", String(!!problem));
    }
    const all = Math.max(0, frameCount - 1);
    if (!problem || !chosen) {
      const first = Math.min(all, Math.round(start * fps));
      range = [first, Math.max(first, Math.min(all, Math.round(end * fps) - 1))];
    }
    view = chosen ? [0, all] : range;
    scrub.min = view[0];
    scrub.max = view[1];
    if ($("video").src && video.src !== $("video").src) video.src = $("video").src;
    const now = [clip.id, ...view].join();
    if (now !== key && video.readyState) seek((range ?? view)[0]);
    key = now;
    cropView();
    position();
  }

  $("answerPlay").onclick = () => {
    if (!view) return;
    if (!video.paused) return video.pause();
    play(current() >= view[1] || current() < view[0] ? view[0] : null, view[1]);
  };
  $("answerPlayRange").onclick = () => range && play(range[0], range[1]);
  for (const [id, step] of [
    ["answerBackSec", () => -Math.round(fps)],
    ["answerBackTenth", () => -tenth()],
    ["answerBackFrame", () => -1],
    ["answerNextFrame", () => 1],
    ["answerNextTenth", tenth],
    ["answerNextSec", () => Math.round(fps)],
  ])
    $(id).onclick = () => seek(current() + step());
  scrub.oninput = () => seek(Number(scrub.value));

  function choose(next) {
    const clip = timeline.activeEpisode();
    if (!clip) return;
    if (next) kept.set(clip.id, next);
    window.clipStudio.answer.choose(next);
  }
  $("answerSource").onchange = () => {
    const clip = timeline.activeEpisode(),
      quiz = window.clipStudio.answer;
    if (!clip) return;
    if ($("answerSource").value === "range") {
      // Starts from what was shown until now, on whole frames.
      const { start, end } = quiz.range();
      choose(kept.get(clip.id) ?? { start: seconds(Math.round(start * fps)), end: Math.min(duration, seconds(Math.round(end * fps))) });
    } else {
      kept.set(clip.id, quiz.chosen());
      choose(null);
    }
  };
  $("answerSetStart").onclick = () => choose({ ...window.clipStudio.answer.range(), start: seconds(current()) });
  $("answerSetEnd").onclick = () => choose({ ...window.clipStudio.answer.range(), end: Math.min(duration, seconds(current() + 1)) });
  for (const [id, side] of [["answerStart", "start"], ["answerEnd", "end"]]) {
    $(id).oninput = () => choose({ ...window.clipStudio.answer.range(), [side]: $(id).value === "" ? null : Number($(id).value) });
    $(id).onblur = sync;
  }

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
    $("answerPlay").textContent = "Pause";
    watch();
  });
  video.addEventListener("pause", () => ($("answerPlay").textContent = "Play"));
  video.addEventListener("error", () => {
    if (video.src) $("answerError").hidden = false;
  });
  new ResizeObserver(cropView).observe(video);

  $("questionPlay").onclick = () => timeline.playActive();
  $("questionEnlarge").onclick = () => {
    const on = document.querySelector("main").classList.toggle("enlarged");
    $("questionEnlarge").setAttribute("aria-pressed", String(on));
    if (on) video.pause();
  };
  // clipstudio:masks follows every change to a clip's quiz draft, its answer range included.
  for (const event of ["clipstudio:change", "clipstudio:stage", "clipstudio:masks"]) document.addEventListener(event, sync);
  return { sync };
})();
