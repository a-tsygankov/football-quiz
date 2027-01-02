const $ = (id) => document.getElementById(id);
// The same editor runs on the local service and online at /studio/ on the quiz Worker.
// Online there is no service: video stays in this browser and only rendered quiz clips are uploaded.
// A YouTube link is the exception: the author's computer downloads it and hands it over (see sendLink).
// Paths are relative, so they resolve against "/" locally and "/studio/" online.
const CLOUD = document.documentElement.dataset.host === "cloud";
let source = null,
  busy = false,
  duration = 0,
  segments = [],
  selected = new Set(),
  fps = 25,
  frameCount = 0,
  seekFrame = null,
  archiveNumber = 0,
  batch = 0,
  activePrefix = "football-quiz",
  saved = [];
let sourceWidth = 0,
  sourceHeight = 0,
  started = 0,
  clock = null;
// The in-browser engine (WebCodecs + WebGL2) renders when the browser supports it; otherwise
// the local service renders with FFmpeg as before.
let engine = null,
  engineReason = null,
  sourceEngine = "server";
const strips = {};
const engineReady = (async () => {
  if (!CLOUD && new URLSearchParams(location.search).get("engine") === "service") {
    engineReason = "The in-browser renderer is switched off (engine=service).";
    notice("engineStatus", engineReason + " The local service renders, which needs FFmpeg.");
    return;
  }
  try {
    const m = await import(
      "./browser/media.js?v=" + document.getElementById("editorVersion").textContent
    );
    engineReason = m.unsupportedReason();
    if (!engineReason) engine = m;
  } catch (e) {
    engineReason = "The in-browser renderer did not load (" + e.message + ").";
  }
  notice(
    "engineStatus",
    CLOUD
      ? engine
        ? "Online: paste a YouTube link, which Clip Studio on your computer downloads for you, or open an MP4 or MOV file. Your files are edited in this browser and never uploaded; only quiz clips you save go to the cloud."
        : engineReason + " The online studio needs current Chrome, Edge or Safari."
      : engine
        ? "Decoding, filters and H.264 encoding run in this browser. FFmpeg is not needed for MP4 or MOV files."
        : engineReason + " The local service renders instead, which needs FFmpeg.",
  );
})();
function filmstripUrl(id) {
  if (!id) return null;
  return sourceEngine === "browser"
    ? strips[id] || null
    : "filmstrip/" + encodeURIComponent(id);
}
function fileTitle(name) {
  return (name.replace(/\\/g, "/").split("/").pop() || "clip").replace(
    /\.[^.]*$/,
    "",
  );
}
// ---------- Workflow tabs ----------
// Tabs only show and hide: the source, clips, filters and drafts stay as they are.
const STAGES = ["import", "cut", "quiz", "export"];
/** The screens' names in the header. */
const STAGE_NAMES = { import: "Import", cut: "Timeline Studio", quiz: "Quiz Pairing", export: "Export" };
const stageTab = (name) => document.querySelector('#tabs [data-stage="' + name + '"]');
/** Switches a play button between its two pictures. */
function setPlaying(button, playing) {
  const label = button.getAttribute("aria-label");
  button.setAttribute("aria-label", playing ? label.replace(/play/i, (w) => (w === "Play" ? "Pause" : "pause")) : label.replace(/pause/i, (w) => (w === "Pause" ? "Play" : "play")));
  button.querySelector("use").setAttribute("href", playing ? "#i-pause" : "#i-play");
}
/** Reads or writes a layout preference; private browsing may refuse, then the default is used. */
function preference(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {}
  return null;
}
let stage = "import";
function showStage(name) {
  stage = name;
  document.querySelector("main").dataset.stage = name;
  $("importPanel").hidden = name !== "import";
  $("finish").hidden = name !== "export";
  // Quiz questions keeps the picture, and takes the filmstrip along to choose and trim clips.
  $("workspace").hidden = name !== "cut" && name !== "quiz";
  $("quizPanel").hidden = name !== "quiz";
  $("workspace").setAttribute("aria-labelledby", stageTab(name === "quiz" ? "quiz" : "cut").id);
  for (const s of STAGES) {
    stageTab(s).setAttribute("aria-selected", String(s === name));
    stageTab(s).tabIndex = s === name ? 0 : -1;
  }
  $("stageName").textContent = STAGE_NAMES[name];
  const body = document.querySelector(".timeline-body"),
    home = $(name === "quiz" ? "questionStrip" : "timelineHome");
  if (body.parentElement !== home) home.append(body);
  if ($("workspace").hidden) $("video").pause();
  if (name === "export") describeLook();
  document.dispatchEvent(new CustomEvent("clipstudio:stage", { detail: name }));
}
function showTabs(open) {
  $("tabs").hidden = !open;
  $("tabsToggle").setAttribute("aria-expanded", String(open));
  $("tabsToggle").querySelector("span").textContent = open ? "Hide workflow tabs" : "Show workflow tabs";
}
$("tabs").onclick = (e) => {
  const tab = e.target.closest("[data-stage]");
  if (tab) showStage(tab.dataset.stage);
};
$("tabs").onkeydown = (e) => {
  const at = STAGES.indexOf(stage),
    last = STAGES.length - 1,
    to = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at ? at - 1 : last, Home: 0, End: last }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  showStage(STAGES[to]);
  stageTab(STAGES[to]).focus();
};
$("tabsToggle").onclick = () => {
  const open = $("tabs").hidden;
  showTabs(open);
  preference("clip-studio-tabs", open ? "open" : "hidden");
};
const edgeNames = ["Left", "Top", "Right", "Bottom"];
for (const [i, name] of edgeNames.entries()) {
  const label = document.createElement("label"),
    slider = document.createElement("input"),
    value = document.createElement("output");
  slider.type = "range";
  slider.min = 0;
  slider.max = 45;
  slider.value = 0;
  slider.id = "edge" + i;
  value.value = "0%";
  slider.oninput = () => {
    value.value = slider.value + "%";
    guide();
    refreshSizes();
  };
  label.append(name + " ", value, slider);
  $("edges").append(label);
}
function crop() {
  return edgeNames.map((_, i) => Number($("edge" + i).value));
}
function guide() {
  const [l, t, r, b] = crop();
  const v = $("video");
  if (!v.videoWidth || !v.clientWidth) return;
  const scale = Math.min(
    v.clientWidth / v.videoWidth,
    v.clientHeight / v.videoHeight,
  );
  const w = v.videoWidth * scale,
    h = v.videoHeight * scale;
  const dx = (v.clientWidth - w) / 2,
    dy = (v.clientHeight - h) / 2;
  Object.assign($("crop").style, {
    left: dx + (w * l) / 100 + "px",
    top: dy + (h * t) / 100 + "px",
    width: (w * (100 - l - r)) / 100 + "px",
    height: (h * (100 - t - b)) / 100 + "px",
  });
  $("crop").hidden = !source || !crop().some(Boolean);
}
new ResizeObserver(guide).observe($("video"));
function refreshSizes(reset = false) {
  const field = $("resolution"),
    prior = reset ? "original" : field.value;
  const [l, t, r, b] = crop();
  const w = 2 * Math.floor((sourceWidth * (100 - l - r)) / 200),
    h = 2 * Math.floor((sourceHeight * (100 - t - b)) / 200);
  const options = [
    new Option(
      w && h ? "Original after crop · " + w + " × " + h : "Original",
      "original",
    ),
  ];
  for (const size of [2160, 1440, 1080, 720, 480, 360, 240, 144]) {
    const shorter = Math.min(w, h);
    if (size >= shorter) continue;
    const even = (n) => Math.min(n, 2 * Math.round((n * size) / shorter / 2));
    options.push(new Option(even(w) + " × " + even(h), String(size)));
  }
  field.replaceChildren(...options);
  field.value = options.some((o) => o.value === prior) ? prior : "original";
}
function exportResolution() {
  return $("resolution").value === "original"
    ? "original"
    : Number($("resolution").value);
}
// Shows the chosen filter on the player; the export applies the same WebGL filters.
const lookReady = import(
  "./browser/preview.js?v=" + document.getElementById("editorVersion").textContent
)
  .then((m) => new m.FilterPreview($("video"), $("look")))
  .catch(() => null);
/** Preview only: off shows the plain picture; the chosen filters stay and exports still use them. */
let lookOn = true;
for (const id of ["lookToggle", "questionLook"])
  $(id).onclick = () => {
    lookOn = !lookOn;
    for (const other of ["lookToggle", "questionLook"])
      $(other).setAttribute("aria-pressed", String(lookOn));
    $("questionLook").textContent = lookOn ? "Filtered" : "Filter off";
    $("lookNote").hidden = lookOn;
    syncLook();
    document.dispatchEvent(new CustomEvent("clipstudio:change"));
  };
/** The Export tab says which picture settings its files get. */
function describeLook() {
  const night = $("filter").value === "night",
    edges = crop();
  $("exportLook").textContent =
    "Picture: " +
    $("filter").selectedOptions[0].textContent +
    (night ? ($("hideCaptions").checked ? ", captions hidden" : ", captions shown") : "") +
    (edges.some(Boolean) ? ", crop " + edgeNames.map((n, i) => n.toLowerCase() + " " + edges[i] + "%").join(", ") : ", no crop") +
    ". Change it under Cut clips.";
}
/** The quiz panel's masks of these clips (source seconds, percent of the frame). */
function episodeMasks(list) {
  return window.clipStudio?.masksFor?.(list) ?? [];
}
function syncLook() {
  lookReady.then((look) => {
    if (!look) return;
    look.setMasks(source && lookOn ? episodeMasks(segments) : [], fps);
    look.set(source && lookOn ? $("filter").value : "none");
  });
}
function syncMasks() {
  lookReady.then((look) =>
    look?.setMasks(source && lookOn ? episodeMasks(segments) : [], fps),
  );
}
document.addEventListener("clipstudio:masks", syncMasks);
document.addEventListener("clipstudio:change", syncMasks);
$("filter").onchange = () => {
  $("hideCaptions").disabled = $("filter").value !== "night";
  syncLook();
  renderSegments();
};
function notice(id, text, error = false) {
  const el = $(id);
  el.hidden = false;
  el.dataset.error = String(error);
  el.textContent = text;
}
function validateUrl() {
  let valid = false;
  try {
    const u = new URL($("url").value.trim());
    valid =
      u.protocol === "https:" &&
      ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"].includes(
        u.hostname,
      ) &&
      !u.username &&
      !u.password &&
      u.pathname !== "/";
  } catch {}
  const allowed = $("authorized").checked;
  $("url").setAttribute("aria-invalid", String(!!$("url").value && !valid));
  notice(
    "urlHint",
    !valid
      ? "Enter a valid HTTPS YouTube video URL, such as https://www.youtube.com/watch?v=…"
      : !allowed
        ? "Valid link. Tick the permission box to import it."
        : "Valid YouTube link · ready to import.",
    !!$("url").value && !valid,
  );
  $("load").disabled = busy || (!!link && !link.id) || !valid || !allowed;
  return valid && allowed;
}
function setBusy(value) {
  busy = value;
  document.dispatchEvent(new CustomEvent("clipstudio:change"));
  syncTimelineBusy();
  $("play").disabled = value || !source;
  $("resolution").disabled = value || !source;
  $("nextIndex").disabled = value || !source;
  for (const [id, sign] of [["backTenth", "Back"], ["nextTenth", "Forward"]])
    $(id).title = sign + " " + (tenth() / fps).toFixed(3).replace(/0+$/, "") + " s (" + tenth() + (tenth() === 1 ? " frame)" : " frames)");
  syncMarks();
  ["whole", "replace", "add", "addClip", "cut", "markStart", "markEnd"].forEach(
    (id) => ($(id).disabled = value || !source),
  );
  $("file").disabled = value;
  $("url").disabled = value;
  $("authorized").disabled = value;
  $("filter").disabled = value;
  $("hideCaptions").disabled = value || $("filter").value !== "night";
  $("clipName").disabled = value;
  for (const id of ["start", "end", ...edgeNames.map((_, i) => "edge" + i)])
    $(id).disabled = value;
  $("segments")
    .querySelectorAll("button,select,input")
    .forEach(
      (el) =>
        (el.disabled =
          value ||
          (el.type === "number" && el.previousElementSibling?.value === "cut")),
    );
  $("export").disabled = value || !source || !segments.length;
  validateUrl();
  updateSelection();
  updateZip();
  for (const id of [
    "backSec",
    "backTenth",
    "nextTenth",
    "backFrame",
    "nextFrame",
    "nextSec",
    "centerFine",
    "fineScrub",
  ])
    $(id).disabled = value || !source;
  if (value) {
    started = Date.now();
    $("operation").hidden = false;
    clearInterval(clock);
    clock = setInterval(() => {
      $("elapsed").textContent =
        Math.floor((Date.now() - started) / 1000) + "s elapsed";
    }, 500);
  } else {
    clearInterval(clock);
    $("operation").hidden = true;
  }
}
function progress(phase, percent = null) {
  $("phase").textContent = phase;
  const bar = $("progress");
  if (Number.isFinite(percent)) bar.value = Math.max(0, Math.min(100, percent));
  else bar.removeAttribute("value");
  bar.max = 100;
}
async function call(path, body, json) {
  const job = crypto.randomUUID(),
    url = path + (path.includes("?") ? "&" : "?") + "job=" + job,
    importing = path.startsWith("import");
  let stopped = false,
    polling = false;
  progress(importing ? "Sending import request" : "Sending request");
  const poll = setInterval(async () => {
    if (stopped || polling) return;
    polling = true;
    try {
      if (CLOUD) return;
      const r = await fetch("progress/" + job, { cache: "no-store" });
      if (r.ok) {
        const d = await r.json();
        if (!stopped && d.phase !== "Waiting for server")
          progress(d.phase, d.percent);
      }
    } catch {
    } finally {
      polling = false;
    }
  }, 400);
  try {
    let r;
    if (!json) {
      r = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", url);
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable)
            progress(
              importing ? "Uploading local file" : "Uploading rendered clips",
              (100 * e.loaded) / e.total,
            );
        };
        xhr.upload.onload = () =>
          progress(importing ? "Preparing local video" : "Saving");
        xhr.onerror = () => reject(Error(CLOUD ? "Cannot reach the quiz server. Check the connection and try again." : "Cannot reach local server. Check that Clip Studio is running, then try again."));
        xhr.onload = () =>
          resolve({
            ok: xhr.status >= 200 && xhr.status < 300,
            status: xhr.status,
            json: async () => JSON.parse(xhr.responseText),
          });
        xhr.send(body);
      });
    } else
      r = await fetch(url, {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      });
    let d;
    try {
      d = await r.json();
    } catch {
      throw Error(
        "The server gave an answer that could not be read (HTTP " + r.status + "). Try again in a minute.",
      );
    }
    if (!r.ok) throw Object.assign(Error(d.error || "The request failed (HTTP " + r.status + "). Try again in a minute."), { status: r.status });
    return d;
  } catch (e) {
    if (e instanceof TypeError)
      throw Error(
        CLOUD
          ? "Cannot reach the quiz server. Check the connection and try again."
          : "Cannot reach local server. Check that Clip Studio is running, then try again.",
      );
    throw e;
  } finally {
    stopped = true;
    clearInterval(poll);
  }
}
async function importFile(file) {
  await engineReady;
  let reason = null;
  if (engine) {
    progress("Reading the video in this browser");
    try {
      return await engine.openSource(file, fileTitle(file.name));
    } catch (e) {
      reason = e.message;
    }
  }
  if (CLOUD)
    throw Error(
      (reason || engineReason) +
        " Online, the editor reads MP4 and MOV files in the browser only; use the local Clip Studio for other files.",
    );
  if (file.size > 250 * 1024 * 1024)
    throw Error(
      (reason ? reason + " " : "") +
        "The local service converts files up to 250 MB only. Trim or compress the file, or save it as an H.264 MP4, which opens in the browser at any size up to 4 GB.",
    );
  const form = new FormData();
  form.append("file", file);
  try {
    return await call("import", form, false);
  } catch (e) {
    throw Error(reason ? reason + " The local service could not convert it either: " + e.message : e.message);
  }
}
/** Opens a file for the answer video, in the engine that holds the editor's video. */
async function importAnswer(file) {
  if (!file.size || file.size > 4 * 1024 * 1024 * 1024) throw Error("Choose a nonempty video smaller than 4 GB.");
  if (sourceEngine === "browser") {
    progress("Reading the answer video in this browser");
    try {
      return await engine.openSource(file, fileTitle(file.name));
    } catch (e) {
      throw Error(e.message + " Choose an MP4 or MOV file for the answer.");
    }
  }
  if (file.size > 250 * 1024 * 1024) throw Error("The local service converts files up to 250 MB only. Choose a smaller file, or trim this one first.");
  const form = new FormData();
  form.append("file", file);
  return call("import", form, false);
}
/** Lets go of a video that is no longer shown. The service cleans up its own when it stops. */
function closeVideo(id) {
  if (!id?.startsWith("local-")) return;
  delete strips[id];
  engine.closeSource(id);
}
// YouTube links by video title, so an earlier clip can ask for its video with the link filled in.
const URLS_KEY = "clip-studio-urls";
function readUrls() {
  try {
    const list = JSON.parse(localStorage.getItem(URLS_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function rememberUrl(title, url) {
  if (title && url) preference(URLS_KEY, JSON.stringify([{ title, url }, ...readUrls().filter((e) => e.title !== title)].slice(0, 50)));
}
/** A page cannot reopen a video by itself: goes to Import and says which one is needed, and why. */
function askForVideo(title, why) {
  const url = readUrls().find((e) => e.title === title)?.url;
  showStage("import");
  if (url) {
    $("url").value = url;
    validateUrl();
  }
  notice("importStatus", "Open “" + title + "” again " + why + "." + (url ? " Its YouTube link is filled in." : ""));
  $(url ? "authorized" : "file").focus();
}
async function importUrl(url) {
  await engineReady;
  if (!engine) {
    const d = await call("import", { url, authorized: true }, true);
    rememberUrl(d.title, url);
    return d;
  }
  const d = await call("import?raw=1", { url, authorized: true }, true);
  rememberUrl(d.title, url);
  progress("Opening the download in this browser");
  const response = await fetch("media/" + d.id);
  if (!response.ok) throw Error("The downloaded video could not be read. Import the link again.");
  return engine.openSource(await response.blob(), d.title);
}
// ---------- YouTube links online ----------
// The link waits in the cloud until Clip Studio on the author's computer downloads it; then the
// video opens here. Editing goes on meanwhile, and a reloaded page picks the link up again.
let link = null,
  linkTimer = null;
const LINK_KEY = "clip-studio-link";
function setLink(value) {
  link = value;
  clearTimeout(linkTimer);
  try {
    if (link) localStorage.setItem(LINK_KEY, link.id);
    else localStorage.removeItem(LINK_KEY);
  } catch {}
  $("linkPanel").hidden = !link;
  if (!link) $("linkOpen").hidden = true;
  validateUrl();
}
function showLink(text, percent, ready = false) {
  // Only a changed text is announced again by screen readers.
  if ($("linkStatus").textContent !== text) $("linkStatus").textContent = text;
  $("linkProgress").hidden = ready;
  if (Number.isFinite(percent)) $("linkProgress").value = percent;
  else $("linkProgress").removeAttribute("value");
  $("linkOpen").hidden = !ready;
  $("linkCancel").textContent = "Cancel link";
}
async function linkCall(path, options = {}) {
  let r;
  try {
    r = await fetch("/quiz/studio/imports" + path, { cache: "no-store", ...options });
  } catch {
    throw Error("Cannot reach the quiz server. Check the connection and try again.");
  }
  if (r.ok) return r;
  const d = await r.json().catch(() => ({}));
  throw Object.assign(Error(d.error || "The quiz server answered HTTP " + r.status + ". Try again in a minute."), { status: r.status });
}
function askSignIn() {
  notice("importStatus", "Sign in under Quiz questions, then import the link.", true);
  showStage("quiz");
  const token = $("qToken");
  if (token) {
    token.scrollIntoView({ block: "center" });
    token.focus();
  }
}
async function sendLink(url) {
  await engineReady;
  if (!engine) return notice("importStatus", engineReason, true);
  // A different link takes the place of the one before.
  if (link && !link.id) return;
  $("importStatus").hidden = true;
  setLink({ id: "" });
  showLink("Sending the link…");
  try {
    const r = await linkCall("", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, authorized: true }),
    });
    const d = await r.json();
    // Cancelled while it was being sent.
    if (!link) return void linkCall("/" + d.id, { method: "DELETE" }).catch(() => {});
    setLink({ id: d.id });
    followLink(d);
  } catch (e) {
    setLink(null);
    if (e.status === 401) askSignIn();
    else notice("importStatus", e.message, true);
  }
}
function followLink(d) {
  if (d.status === "failed") {
    const text = "Your computer could not download this video: " + d.error;
    setLink(null);
    notice("importStatus", text, true);
    // Someone editing stays where they are and sees it in the bar on top.
    if (!source) return showStage("import");
    if (stage === "import") return;
    $("linkPanel").hidden = false;
    showLink(text, 0);
    $("linkProgress").hidden = true;
    $("linkCancel").textContent = "Dismiss";
    return;
  }
  if (d.status === "ready") {
    link.title = d.title;
    rememberUrl(d.title, d.url);
    // Open it at once, unless that would drop episodes kept from the current video.
    if (!segments.length && !busy) return openLink();
    showLink(
      segments.length
        ? "“" + d.title + "” is ready. Opening it replaces the current video and its " + segments.length + " clip(s)."
        : "“" + d.title + "” is ready.",
      100,
      true,
    );
    return;
  }
  showLink(
    d.status === "working"
      ? (d.phase || "Downloading") + " · on your computer"
      : d.computerOnline
        ? "Waiting for your computer to pick up the link…"
        : "Your computer is not connected. Start Clip Studio there and the download begins by itself. You can close this page and come back.",
    d.status === "working" ? d.percent : null,
  );
  linkTimer = setTimeout(checkLink, d.status === "working" ? 2000 : 4000);
}
async function checkLink() {
  clearTimeout(linkTimer);
  const id = link?.id;
  if (!id || document.hidden) return;
  try {
    const d = await (await linkCall("/" + id)).json();
    if (link?.id === id) followLink(d);
  } catch (e) {
    if (link?.id !== id) return;
    if (e.status === 404 || e.status === 401) {
      setLink(null);
      if (e.status === 401) askSignIn();
      else notice("importStatus", e.message, true);
    } else {
      showLink(e.message);
      linkTimer = setTimeout(checkLink, 10000);
    }
  }
}
function openLink() {
  const { id, title } = link;
  showLink("“" + title + "” is ready.", 100, true);
  return load(async () => {
    progress("Loading the video from the cloud");
    const r = await linkCall("/" + id + "/video"),
      total = Number(r.headers.get("content-length")),
      reader = r.body.getReader(),
      parts = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      loaded += value.length;
      progress("Loading the video from the cloud", total ? (100 * loaded) / total : null);
    }
    progress("Reading the video in this browser");
    const opened = await engine.openSource(new Blob(parts, { type: "video/mp4" }), title);
    setLink(null);
    return opened;
  });
}
$("linkOpen").onclick = () => {
  if (link && !busy) openLink();
};
$("linkCancel").onclick = () => {
  const id = link?.id;
  setLink(null);
  if (id) linkCall("/" + id, { method: "DELETE" }).catch(() => {});
};
if (CLOUD) {
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && link?.id && $("linkOpen").hidden) checkLink();
  });
  engineReady.then(() => {
    let id = null;
    try {
      id = localStorage.getItem(LINK_KEY);
    } catch {}
    if (!id || !engine || link) return;
    setLink({ id });
    showLink("Checking your YouTube link…");
    checkLink();
  });
}
async function load(task) {
  if (busy) return;
  setBusy(true);
  notice("importStatus", "Importing video…");
  $("status").textContent = "Importing video…";
  try {
    const d = await task(),
      before = source;
    sourceEngine = d.engine === "browser" ? "browser" : "server";
    source = d.id;
    duration = d.duration;
    fps = d.fps || 25;
    frameCount = d.frames || Math.round(duration * fps);
    seekFrame = null;
    sourceName = d.title || "Imported video";
    $("clipName").value = d.prefix || "clip";
    syncPrefix(true);
    $("sourceTitle").textContent = sourceName;
    sourceWidth = d.width || 0;
    sourceHeight = d.height || 0;
    refreshSizes(true);
    segments = [];
    selected = new Set();
    resetTimeline();
    $("start").value = 0;
    $("end").value = Math.min(15, d.duration).toFixed(3);
    // Read before the first render, which saves the (still empty) list.
    if (!restoreClips()) renderSegments();
    $("start").max = duration;
    $("video").src = d.url || "media/" + d.id;
    answer.closeFiles();
    closeVideo(before);
    // iPhones load no picture until the video plays or seeks, so ask for the first frame.
    $("video").addEventListener("loadedmetadata", () => ($("video").currentTime = 0.001), { once: true });
    if (sourceEngine === "browser")
      engine
        .filmstrip(d.id)
        .then((url) => {
          if (source !== d.id) return URL.revokeObjectURL(url);
          strips[d.id] = url;
          renderSegments();
        })
        .catch(() => {});
    $("end").max = d.duration;
    $("result").hidden = true;
    showStage("cut");
    guide();
    $("status").textContent = "Ready · " + d.duration.toFixed(1) + " seconds";
    notice(
      "importStatus",
      "Video imported · " + d.duration.toFixed(1) + " seconds",
    );
  } catch (e) {
    notice("importStatus", e.message, true);
    $("status").textContent = e.message;
  } finally {
    setBusy(false);
  }
}
$("url").oninput = validateUrl;
$("authorized").onchange = validateUrl;
$("url").onkeydown = (e) => {
  if (e.key === "Enter" && !$("load").disabled) $("load").click();
};
$("load").onclick = () => {
  if (validateUrl()) {
    const url = $("url").value.trim();
    if (CLOUD) sendLink(url);
    else load(() => importUrl(url));
  }
};
$("file").onchange = () => {
  if (!$("file").files[0]) return;
  const file = $("file").files[0];
  $("file").value = "";
  if (!file.size || file.size > 4 * 1024 * 1024 * 1024) {
    notice("importStatus", "Choose a nonempty video smaller than 4 GB.", true);
    return;
  }
  load(() => importFile(file));
};
/** Renders in the browser for browser sources, otherwise in the local service. */
async function renderEdit(body, masks) {
  if (sourceEngine !== "browser")
    return call("export", masks ? { ...body, masks } : body, true);
  progress("Preparing the renderer");
  return engine.render(body, progress, masks);
}
/** An answer file is shown whole; the resolution applies when the file is large enough for it. */
function answerFileSettings(id, resolution) {
  const { width, height } = engine.source(id);
  return { id, crop: [0, 0, 0, 0], resolution: Number(resolution) > Math.min(width, height) ? "original" : resolution };
}
/** SHA-256 of a blob in hex: online clips are stored once under their hash. */
async function sha256Hex(blob) {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** Online: uploads one rendered clip unless the cloud already has it; returns its clip key. */
async function uploadClip(blob, label) {
  const hash = await sha256Hex(blob),
    path = "/quiz/studio/clips/" + hash + ".mp4";
  const head = await fetch(path, { method: "HEAD", cache: "no-store" });
  if (head.status === 401) throw Object.assign(Error("Your sign-in has ended. Sign in under Quiz questions, then upload again."), { status: 401 });
  if (head.ok) return "clips/" + hash + ".mp4";
  progress("Uploading " + label);
  const r = await fetch(path, { method: "PUT", body: blob, headers: { "Content-Type": "video/mp4" } });
  if (!r.ok) {
    let message = "The " + label + " could not be uploaded (HTTP " + r.status + "). Check the connection, then upload again.";
    try {
      message = (await r.json()).error || message;
    } catch {}
    throw Error(message);
  }
  return "clips/" + hash + ".mp4";
}
/**
 * The quiz panel's service calls. Saving a browser source renders its clips here first:
 * the redacted clip, the original (the chosen part of this video or of an answer file, else the clip with padding), and the extra-second hint (the last
 * second of the event, unredacted). Locally they go to the service in one form; online
 * each clip is uploaded under its hash and the episode is saved with the clip keys.
 */
async function bridgeCall(path, body) {
  if (path !== "/quiz/studio/episodes" || sourceEngine !== "browser")
    return call(path, body, true);
  await call(path, { ...body, check: true }, true);
  const r = body.render,
    pad = Number(body.originalPadding ?? 2);
  const settings = {
    id: r.id,
    crop: r.crop,
    filter: r.filter,
    hideCaptions: r.hideCaptions,
    resolution: r.resolution,
  };
  const step = (label) => (phase, percent) =>
    progress(label + " · " + phase, percent);
  const redacted = await engine.render(
    { ...settings, start: r.start, end: r.end },
    step("Question clip"),
    body.masks || [],
  );
  const original = await engine.render(
    {
      ...settings,
      ...(body.answer?.file ? answerFileSettings(body.answer.source, r.resolution) : {}),
      filter: "none",
      start: body.answer?.start ?? Math.max(0, r.start - pad),
      end: body.answer?.end ?? Math.min(duration, r.end + pad),
    },
    step("Answer video"),
  );
  const glimpse = await engine
    .render(
      { ...settings, filter: "none", start: Math.max(r.start, r.end - 1), end: r.end },
      step("Extra second"),
    )
    .catch(() => null);
  if (CLOUD) {
    const clips = {
      redacted: await uploadClip(redacted.blob, "redacted clip"),
      original: await uploadClip(original.blob, "original clip"),
      ...(glimpse ? { glimpse: await uploadClip(glimpse.blob, "extra second") } : {}),
    };
    return call(path, { ...body, clips }, true);
  }
  const form = new FormData();
  form.append("data", JSON.stringify(body));
  form.append("redacted", redacted.blob, "redacted.mp4");
  form.append("original", original.blob, "original.mp4");
  if (glimpse) form.append("glimpse", glimpse.blob, "glimpse.mp4");
  return call(path, form, false);
}
for (const [button, field] of [["markStart", "start"], ["markEnd", "end"]]) {
  $(button).title = "Set the " + field + " to the current position";
  $(button).onclick = () => {
    $(field).value = frameTime().toFixed(3);
    syncMarks();
  };
  $(field).oninput = syncMarks;
}
/** The marked range's length next to the marks, or what is wrong with it. */
function syncMarks() {
  const a = Number($("start").value),
    b = Number($("end").value),
    problem =
      !source ? "" : !$("start").value || !$("end").value || a < 0 || b > duration + 0.001 ? "Outside the video" : b <= a ? "End is before start" : "";
  $("markLength").textContent = !source ? "–" : problem || (Math.round((b - a) * fps) / fps).toFixed(2) + " s";
  $("markLength").dataset.error = String(!!problem);
  for (const id of ["start", "end"]) $(id).setAttribute("aria-invalid", String(!!problem));
}
/** One kept clip. Its id stays the same while it is trimmed, so its quiz draft stays with it. */
function item(start, end, transition = { kind: "cut", duration: 0 }, id = crypto.randomUUID()) {
  return { id, start, end, transition: { ...transition } };
}
// ---------- The clip list, kept in localStorage per video ----------
// A page cannot reopen a local file by itself, so the clips wait until the same video is opened again.
const CLIPS_KEY = "clip-studio-clips";
let sourceName = "";
function readClips() {
  try {
    const list = JSON.parse(localStorage.getItem(CLIPS_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
/** The same video imported again can differ by a frame or two, depending on what decoded it. */
const sameVideo = (e) => e.title === sourceName && Math.abs(e.duration - duration) < 0.5;
function saveClips() {
  if (!source) return;
  const rest = readClips().filter((e) => !sameVideo(e));
  if (segments.length)
    rest.unshift({
      title: sourceName,
      duration,
      clips: segments.map((s) => ({ ...s, selected: selected.has(s) })),
      active: timeline.activeEpisode()?.id ?? null,
      crop: crop(),
      filter: $("filter").value,
      hideCaptions: $("hideCaptions").checked,
      resolution: $("resolution").value,
    });
  try {
    localStorage.setItem(CLIPS_KEY, JSON.stringify(rest.slice(0, 30)));
  } catch {
    /* Storage is full or blocked: editing goes on, only the reminder is lost. */
  }
}
/** Puts back the clips and picture settings last used with this video. Returns how many clips. */
function restoreClips() {
  const kept = readClips().find(sameVideo);
  if (!kept) return 0;
  const clips = [];
  for (const c of Array.isArray(kept.clips) ? kept.clips : []) {
    const start = Number(c.start),
      end = Math.min(Number(c.end), duration);
    if (start >= (clips.at(-1)?.end ?? 0) && Math.round(end * fps) > Math.round(start * fps))
      clips.push(Object.assign(item(start, end, c.transition, c.id), { kept: c.selected }));
  }
  if (!clips.length) return 0;
  useLook(kept);
  timeline.bringBack(clips, kept.active);
  return clips.length;
}
/** Puts back the picture settings a clip was cut or saved with. */
function useLook(kept) {
  if ([...$("filter").options].some((o) => o.value === kept.filter)) $("filter").value = kept.filter;
  $("hideCaptions").checked = kept.hideCaptions !== false;
  edgeNames.forEach((_, i) => {
    const slider = $("edge" + i);
    slider.value = Number(kept.crop?.[i]) || 0;
    slider.previousElementSibling.value = slider.value + "%";
  });
  refreshSizes();
  if ([...$("resolution").options].some((o) => o.value === String(kept.resolution))) $("resolution").value = kept.resolution;
}
document.addEventListener("change", (e) => {
  if (source && !busy && e.target.closest("#filter, #hideCaptions, #edges, #resolution")) saveClips();
});
function range() {
  let a = Number($("start").value),
    b = Number($("end").value);
  if (
    !source ||
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    a < 0 ||
    b <= a ||
    b > duration + 0.001
  ) {
    notice(
      "timelineStatus",
      "Choose a start and an end inside the video, with the end after the start. The video is " + duration.toFixed(2) + " s long.",
      true,
    );
    return null;
  }
  return [
    Math.round(a * fps) / fps,
    Math.min(Math.round(b * fps) / fps, duration),
  ];
}
function updateLength() {
  const gross = segments.reduce((sum, s) => sum + s.end - s.start, 0);
  const overlap = segments
    .slice(1)
    .reduce(
      (sum, s) =>
        sum + (s.transition.kind === "cut" ? 0 : s.transition.duration),
      0,
    );
  $("length").textContent =
    segments.length +
    " clip" +
    (segments.length === 1 ? "" : "s") +
    " · " +
    (gross - overlap).toFixed(1) +
    " s total";
  $("export").disabled = busy || !source || !segments.length;
}
function updateSelection() {
  const n = segments.filter((s) => selected.has(s)).length;
  for (const id of ["exportGroup", "exportSeparate"])
    $(id).disabled = busy || !source || !n;
  $("selectAll").disabled = busy || !source || !segments.length;
  $("selectNone").disabled = busy || !n;
  document.dispatchEvent(new CustomEvent("clipstudio:selection"));
}
$("selectAll").onclick = () => {
  selected = new Set(segments);
  renderSegments();
};
$("selectNone").onclick = () => {
  selected.clear();
  renderSegments();
};
function selectedPlan() {
  return segments.flatMap((s, i) =>
    selected.has(s)
      ? [
          {
            ...s,
            transition:
              i > 0 && selected.has(segments[i - 1])
                ? { ...s.transition }
                : { kind: "cut", duration: 0 },
          },
        ]
      : [],
  );
}
function slug(value) {
  return (
    Array.from(
      value
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, ""),
    )
      .slice(0, 64)
      .join("")
      .replace(/-+$/, "") || "clip"
  );
}
function syncPrefix(force = false) {
  let next = slug($("clipName").value);
  if (force || next !== activePrefix) {
    activePrefix = next;
    archiveNumber = 0;
    batch++;
    $("nextIndex").value = 1;
  }
  return next;
}
$("clipName").onchange = () => {
  $("clipName").value = syncPrefix();
  updateZip();
};
/** answer: the index of the clip file this answer video belongs to, and its part of the name. */
function addDownload(d, answer = null) {
  const prefix = syncPrefix();
  const existing = saved.find(
    (e) => e.id === d.id && e.batch === batch && e.part === answer?.part && (!answer || e.index === answer.index),
  );
  if (existing) return existing;
  let index = answer?.index ?? Number($("nextIndex").value);
  if (!Number.isInteger(index) || index < 1 || index > 99999)
    throw Error("Choose an index between 1 and 99999.");
  while (!answer && currentEntries().some((e) => e.index === index)) index++;
  if (index > 99999)
    throw Error("Choose a new filename prefix to start another batch.");
  if (!answer) $("nextIndex").value = Math.min(99999, index + 1);
  // Keep old downloads even when returning to a prefix used earlier.
  const name = prefix + " -- " + String(index).padStart(2, "0") + (answer ? " " + answer.part : "") + ".mp4";
  const href = d.blob
    ? d.url
    : "download/" + d.id + "?" + new URLSearchParams({ prefix, index, ...(answer && { part: answer.part }) });
  const entry = { id: d.id, source, prefix, index, part: answer?.part, name, href, batch, blob: d.blob };
  saved.push(entry);
  const row = document.createElement("p"),
    a = document.createElement("a");
  a.className = "download";
  a.href = href;
  a.download = name;
  a.textContent = "Download " + name;
  const preview = document.createElement("button");
  preview.type = "button";
  preview.textContent = "Preview";
  preview.onclick = () => {
    showResult(d.url, entry);
    $("result").scrollIntoView({ block: "nearest" });
  };
  row.className = "clip-result";
  row.append(a, document.createTextNode(" "), preview);
  $("clipFiles").append(row);
  $("clipResults").hidden = false;
  updateZip();
  return entry;
}
function currentEntries() {
  return saved.filter((e) => e.batch === batch);
}
function updateZip() {
  const n = currentEntries().length;
  $("zip").disabled = busy || !n;
  $("zip").textContent = "Download current batch as ZIP (" + n + ")";
}

$("zip").onclick = async () => {
  if (busy) return;
  const items = currentEntries();
  if (!items.length) return;
  setBusy(true);
  progress("Packaging completed clips");
  try {
    const index = ++archiveNumber;
    let blob;
    if (items.every((e) => e.blob)) {
      blob = await engine.zip(items.map((e) => ({ name: e.name, blob: e.blob })));
    } else {
      const res = await fetch("archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prefix: activePrefix,
          index,
          items: items.map(({ id, prefix, index, part }) => ({ id, prefix, index, part })),
        }),
      });
      if (!res.ok) {
        const d = await res.json();
        throw Error(d.error);
      }
      blob = await res.blob();
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download =
      activePrefix + " -- " + String(index).padStart(2, "0") + ".zip";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    notice("zipStatus", "ZIP ready · " + items.length + " files");
  } catch (e) {
    notice("zipStatus", e.message, true);
  } finally {
    setBusy(false);
  }
};
function frameTime() {
  return Math.min(
    duration,
    (seekFrame ?? Math.floor($("video").currentTime * fps + 1e-6)) / fps,
  );
}
function updatePosition() {
  syncTimelinePosition();
  const n = Math.max(
    0,
    Math.min(
      frameCount - 1,
      seekFrame ?? Math.floor($("video").currentTime * fps + 1e-6),
    ),
  );
  $("position").textContent =
    (n / fps).toFixed(3) + " s · frame " + (n + 1) + " / " + frameCount + " · " + fps.toFixed(2) + " fps";
  const scrub = $("fineScrub");
  if (n >= Number(scrub.min) && n <= Number(scrub.max)) scrub.value = n;
}
function centerFine() {
  const n = Math.max(
      0,
      Math.min(
        frameCount - 1,
        seekFrame ?? Math.floor($("video").currentTime * fps + 1e-6),
      ),
    ),
    scrub = $("fineScrub");
  scrub.min = Math.max(0, n - Math.round(fps));
  scrub.max = Math.min(Math.max(0, frameCount - 1), n + Math.round(fps));
  scrub.value = n;
  updatePosition();
}
function seekTo(n) {
  if (!source || busy || !frameCount) return;
  const v = $("video");
  v.pause();
  seekFrame = Math.max(0, Math.min(frameCount - 1, n));
  v.currentTime = Math.min(duration - 0.000001, (seekFrame + 0.1) / fps);
  updatePosition();
}
function stepFrames(n) {
  seekTo((seekFrame ?? Math.floor($("video").currentTime * fps + 1e-6)) + n);
  centerFine();
}
$("backFrame").onclick = () => stepFrames(-1);
$("nextFrame").onclick = () => stepFrames(1);
/** 0.1 s in whole frames: 3 frames (0.12 s) at 25 fps, 3 (0.1 s) at 30 fps. */
const tenthOf = (perSecond) => Math.max(1, Math.round(perSecond / 10));
const tenth = () => tenthOf(fps);
$("backTenth").onclick = () => stepFrames(-tenth());
$("nextTenth").onclick = () => stepFrames(tenth());
$("backSec").onclick = () => stepFrames(-Math.round(fps));
$("nextSec").onclick = () => stepFrames(Math.round(fps));
$("centerFine").onclick = centerFine;
$("fineScrub").oninput = () => seekTo(Number($("fineScrub").value));
$("video").addEventListener("seeked", () => {
  seekFrame = null;
  updatePosition();
});
$("video").addEventListener("loadedmetadata", () => {
  sourceWidth = $("video").videoWidth;
  sourceHeight = $("video").videoHeight;
  refreshSizes();
  guide();
  centerFine();
  syncLook();
});
$("video").addEventListener("timeupdate", updatePosition);
document.addEventListener("keydown", (e) => {
  if (
    !source ||
    busy ||
    e.ctrlKey ||
    e.altKey ||
    e.metaKey ||
    e.target.closest("input,select,textarea,button,video,a,[contenteditable]")
  )
    return;
  if (e.key === "," || e.key === ".") stepFrames(e.key === "," ? -1 : 1);
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    e.preventDefault();
    stepFrames(
      (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? Math.round(fps) : 1),
    );
  }
});
/** The answer reveal of each clip, as Quiz questions shows it: its range, its file if it has one, and any problem. */
function answersFor(clips) {
  return (
    window.clipStudio?.answersFor?.(clips) ??
    clips.map(() => ({ problem: "Quiz questions did not load. Reload the page to export the answer video." }))
  );
}
/** The Export tab says under each clip which answer video it gets. */
function describeAnswers() {
  const rows = [...document.querySelectorAll("#exportParts .export-answer")];
  if (stage !== "export" || rows.length !== segments.length) return;
  const wanted = $("exportAnswers").checked,
    time = (t) => Math.floor(t / 60) + ":" + (t % 60).toFixed(2).padStart(5, "0");
  answersFor(segments).forEach((part, i) => {
    rows[i].hidden = !wanted;
    rows[i].dataset.error = String(!!part.problem);
    rows[i].firstElementChild.textContent = part.problem
      ? "No answer video yet. " + part.problem
      : "Answer: " +
        (part.file ? "“" + part.file + "”" : part.chosen ? "another part of this video" : "same clip, no filter") +
        " · " + time(part.start) + " – " + time(part.end);
  });
}
for (const event of ["clipstudio:change", "clipstudio:stage", "clipstudio:masks"])
  document.addEventListener(event, describeAnswers);
$("exportAnswers").checked = preference("clip-studio-export-answers") !== "off";
$("exportAnswers").onchange = () => {
  preference("clip-studio-export-answers", $("exportAnswers").checked ? "on" : "off");
  describeAnswers();
};
/** Renders the original footage of one answer: no filter or masks, cropped like its clip unless it is another file. */
function renderAnswer(part) {
  const settings = {
    id: source,
    crop: crop(),
    resolution: exportResolution(),
    filter: "none",
    segments: [{ start: part.start, end: part.end }],
  };
  if (!part.file) return renderEdit(settings);
  const { id } = answer.files.get(part.file);
  return renderEdit(
    sourceEngine === "browser"
      ? { ...settings, ...answerFileSettings(id, settings.resolution) }
      : { ...settings, id, wholeFile: true },
  );
}
function showResult(url, entry) {
  $("output").src = url;
  $("download").href = entry.href;
  $("download").download = entry.name;
  $("result").hidden = false;
}
/** Renders one MP4 per plan (a list of clips), each followed by the answer videos of its clips. */
async function exportPlans(plans, show = false) {
  if (busy || !source || !plans.length) return;
  syncPrefix();
  const settings = {
    id: source,
    crop: crop(),
    resolution: exportResolution(),
    filter: $("filter").value,
    hideCaptions: $("hideCaptions").checked,
  };
  const answers = plans.map((plan) => ($("exportAnswers").checked ? answersFor(plan) : []));
  const total = plans.length + answers.flat().filter((part) => !part.problem).length;
  const missing = [];
  let completed = 0;
  const next = () => notice("status", "Rendering file " + (completed + 1) + " of " + total + "…");
  setBusy(true);
  try {
    for (const [p, plan] of plans.entries()) {
      next();
      const d = await renderEdit({ ...settings, segments: plan }, episodeMasks(plan)),
        entry = addDownload(d);
      completed++;
      if (show) showResult(d.url, entry);
      for (const [i, part] of answers[p].entries()) {
        if (part.problem) {
          missing.push("Clip " + String(segments.findIndex((s) => s.id === plan[i].id) + 1).padStart(2, "0") + ": " + part.problem);
          continue;
        }
        next();
        addDownload(await renderAnswer(part), { index: entry.index, part: plan.length > 1 ? "answer " + (i + 1) : "answer" });
        completed++;
      }
    }
    notice(
      "status",
      "Export complete. " + completed + (completed === 1 ? " file" : " files") + " ready to download." +
        (missing.length ? " Without an answer video: " + missing.join(" ") : ""),
      !!missing.length,
    );
  } catch (e) {
    notice("status", completed + " file(s) completed. " + e.message, true);
  } finally {
    setBusy(false);
  }
}
$("export").onclick = () => exportPlans([segments], true);
$("exportGroup").onclick = () => exportPlans([selectedPlan()].filter((plan) => plan.length));
$("exportSeparate").onclick = () =>
  exportPlans(selectedPlan().map((s) => [{ ...s, transition: { kind: "cut", duration: 0 } }]));
$("video").addEventListener("waiting", () =>
  notice("previewStatus", "Loading video preview…"),
);
$("video").addEventListener("loadeddata", () =>
  notice("previewStatus", "Preview ready"),
);
$("video").addEventListener(
  "playing",
  () => ($("previewStatus").hidden = true),
);
$("video").addEventListener("error", () =>
  notice("previewStatus", "Preview could not play. Try importing again.", true),
);
$("output").addEventListener("error", () =>
  notice(
    "status",
    "Rendered preview could not play; try downloading the file.",
    true,
  ),
);
async function checkEditorVersion() {
  try {
    const response = await fetch("editor-version.json", { cache: "no-store" });
    if (response.ok)
      $("updateNotice").hidden =
        (await response.json()).ui === $("editorVersion").textContent;
  } catch {
    /* The local service may be stopped, or the network down. Keep the current edit open. */
  }
}
const lastWork = readClips()[0];
if (lastWork?.clips?.length)
  notice(
    "importStatus",
    "Last time you kept " +
      lastWork.clips.length +
      (lastWork.clips.length === 1 ? " clip" : " clips") +
      " from “" +
      lastWork.title +
      "”. Open that video again to continue.",
  );
showTabs(preference("clip-studio-tabs") !== "hidden");
showStage("import");
checkEditorVersion();
window.addEventListener("online", checkEditorVersion);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) checkEditorVersion();
});
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("editor-worker.js").catch(() => {});

let pendingInstall = null;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  pendingInstall = event;
  $("install").hidden = false;
});
$("install").onclick = async () => {
  const prompt = pendingInstall;
  if (!prompt) return;
  pendingInstall = null;
  $("install").hidden = true;
  await prompt.prompt();
};
window.addEventListener("appinstalled", () => {
  pendingInstall = null;
  $("install").hidden = true;
});
