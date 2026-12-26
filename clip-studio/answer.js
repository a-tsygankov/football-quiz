/* Quiz questions: the two previews. The question clip plays in the editor's own player with the
   filter and masks; the answer video plays beside it from the same source, unfiltered. */
const answer = (() => {
  // The reveal shows this much before and after the clip (originalPadding when it is saved).
  const PADDING = 2;
  const video = $("answerVideo"),
    scrub = $("answerScrub");
  /** The answer's first and last frame in the source, or null without a clip. */
  let range = null;
  let target = null; // the frame a running seek goes to
  let watching = 0;

  const clock = (t) => Math.floor(t / 60) + ":" + (t % 60).toFixed(2).padStart(5, "0");
  const current = () => target ?? Math.floor(video.currentTime * fps + 1e-6);
  const inside = (n) => Math.max(range[0], Math.min(range[1], n));

  function seek(n) {
    if (!range) return;
    video.pause();
    target = inside(n);
    video.currentTime = Math.min(duration - 0.000001, (target + 0.1) / fps);
    position();
  }
  function position() {
    if (!range) return;
    const n = inside(current());
    scrub.value = n;
    $("answerPosition").textContent = clock((n - range[0]) / fps) + " / " + clock((range[1] - range[0] + 1) / fps);
  }
  function watch() {
    cancelAnimationFrame(watching);
    if (video.paused || !range) return;
    if (current() >= range[1]) return seek(range[1]);
    position();
    watching = requestAnimationFrame(watch);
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
    const clip = source && timeline.activeEpisode();
    const open = stage === "quiz" && !!clip;
    $("questionHead").hidden = $("answerPane").hidden = !open;
    if (!open) {
      video.pause();
      return;
    }
    $("questionRange").textContent = clip.name + " · " + clock(clip.start) + "–" + clock(clip.end);
    $("questionPlay").disabled = busy;
    describeQuestion();
    const from = Math.max(0, clip.start - PADDING),
      to = Math.min(duration, clip.end + PADDING);
    $("answerRange").textContent =
      clock(from) + "–" + clock(to) + " · " + (to - from).toFixed(2) + " s · unfiltered, up to " + PADDING + " s before and after the clip";
    const next = [Math.round(from * fps), Math.max(Math.round(from * fps), Math.min(frameCount, Math.round(to * fps)) - 1)],
      moved = !range || next[0] !== range[0] || next[1] !== range[1];
    range = next;
    scrub.min = range[0];
    scrub.max = range[1];
    if ($("video").src && video.src !== $("video").src) video.src = $("video").src;
    else if (moved && video.readyState) seek(range[0]);
    cropView();
    position();
  }

  $("answerPlay").onclick = () => {
    if (!range) return;
    if (!video.paused) return video.pause();
    if (current() >= range[1] || current() < range[0]) seek(range[0]);
    video.play().catch(() => {});
  };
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
  video.addEventListener("loadedmetadata", () => {
    $("answerError").hidden = true;
    if (range) seek(range[0]);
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
  document.addEventListener("clipstudio:change", sync);
  document.addEventListener("clipstudio:stage", sync);
  return { sync };
})();
