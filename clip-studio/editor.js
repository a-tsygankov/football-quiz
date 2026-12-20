const $ = (id) => document.getElementById(id);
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
$("filter").onchange = () => {
  $("hideCaptions").disabled = $("filter").value !== "night";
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
      ? "Enter a valid HTTPS YouTube video URL."
      : !allowed
        ? "Valid link. Confirm permission to import."
        : "Valid YouTube link · ready to import.",
    !!$("url").value && !valid,
  );
  $("load").disabled = busy || !valid || !allowed;
  return valid && allowed;
}
function setBusy(value) {
  busy = value;
  document.dispatchEvent(new CustomEvent("clipstudio:change"));
  syncTimelineBusy();
  $("play").disabled = value || !source;
  $("resolution").disabled = value || !source;
  $("nextIndex").disabled = value || !source;
  ["whole", "replace", "add", "cut", "markStart", "markEnd"].forEach(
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
    url = path + "?job=" + job;
  let stopped = false,
    polling = false;
  progress(
    path === "/import" ? "Sending import request" : "Sending render request",
  );
  const poll = setInterval(async () => {
    if (stopped || polling) return;
    polling = true;
    try {
      const r = await fetch("/progress/" + job, { cache: "no-store" });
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
            progress("Uploading local file", (100 * e.loaded) / e.total);
        };
        xhr.upload.onload = () => progress("Preparing local video");
        xhr.onerror = () => reject(Error("Cannot reach local server."));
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
        "Server returned an unexpected response (HTTP " + r.status + ").",
      );
    }
    if (!r.ok) throw Error(d.error || "Request failed");
    return d;
  } catch (e) {
    if (e instanceof TypeError)
      throw Error(
        "Cannot reach local server. Check that Clip Studio is running.",
      );
    throw e;
  } finally {
    stopped = true;
    clearInterval(poll);
  }
}
async function load(body, json) {
  if (busy) return;
  setBusy(true);
  notice("importStatus", "Importing video…");
  $("status").textContent = "Importing video…";
  try {
    const d = await call("/import", body, json);
    source = d.id;
    duration = d.duration;
    fps = d.fps || 25;
    frameCount = d.frames || Math.round(duration * fps);
    seekFrame = null;
    $("clipName").value = d.prefix || "clip";
    syncPrefix(true);
    $("sourceTitle").textContent = d.title || "Imported video";
    $("importPanel").open = false;
    sourceWidth = d.width || 0;
    sourceHeight = d.height || 0;
    refreshSizes(true);
    segments = [];
    selected = new Set();
    resetTimeline();
    renderSegments();
    $("finish").open = false;
    $("start").max = duration;
    $("video").src = "/media/" + d.id;
    $("start").value = 0;
    $("end").value = Math.min(15, d.duration).toFixed(6);
    $("end").max = d.duration;
    $("result").hidden = true;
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
  if (validateUrl())
    load({ url: $("url").value.trim(), authorized: true }, true);
};
$("file").onchange = () => {
  if (!$("file").files[0]) return;
  const file = $("file").files[0];
  if (!file.size || file.size > 250 * 1024 * 1024) {
    notice(
      "importStatus",
      "Choose a nonempty video smaller than 250 MB.",
      true,
    );
    $("file").value = "";
    return;
  }
  let f = new FormData();
  f.append("file", $("file").files[0]);
  $("file").value = "";
  load(f, false);
};
$("markStart").onclick = () => ($("start").value = frameTime().toFixed(6));
$("markEnd").onclick = () => ($("end").value = frameTime().toFixed(6));
$("export").onclick = async () => {
  if (busy || !source) return;
  setBusy(true);
  notice("status", "Rendering locally…");
  try {
    let d = await call(
      "/export",
      {
        id: source,
        segments: segments,
        crop: crop(),
        resolution: exportResolution(),
        filter: $("filter").value,
        hideCaptions: $("hideCaptions").checked,
      },
      true,
    );
    $("output").src = d.url;
    const entry = addDownload(d);
    $("download").href = entry.href;
    $("download").download = entry.name;
    $("result").hidden = false;
    notice(
      "status",
      d.cached ? "Reused completed render." : "Export complete.",
    );
  } catch (e) {
    notice("status", e.message, true);
  } finally {
    setBusy(false);
  }
};

function item(start, end, transition = { kind: "cut", duration: 0 }) {
  return { start, end, transition: { ...transition } };
}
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
      "Choose a valid start and end within the source.",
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
    " episode" +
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
function addDownload(d) {
  const prefix = syncPrefix();
  const existing = saved.find((e) => e.id === d.id && e.batch === batch);
  if (existing) return existing;
  let index = Number($("nextIndex").value);
  if (!Number.isInteger(index) || index < 1 || index > 99999)
    throw Error("Choose an index between 1 and 99999.");
  while (currentEntries().some((e) => e.index === index)) index++;
  if (index > 99999)
    throw Error("Choose a new filename prefix to start another batch.");
  $("nextIndex").value = Math.min(99999, index + 1);
  // Keep old downloads even when returning to a prefix used earlier.
  const name = prefix + " -- " + String(index).padStart(2, "0") + ".mp4";
  const href =
    "/download/" + d.id + "?" + new URLSearchParams({ prefix, index });
  const entry = { id: d.id, source, prefix, index, name, href, batch };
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
    $("output").src = d.url;
    $("download").href = href;
    $("download").download = name;
    $("result").hidden = false;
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
    const res = await fetch("/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefix: activePrefix, index, items }),
    });
    if (!res.ok) {
      const d = await res.json();
      throw Error(d.error);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download =
      activePrefix + " -- " + String(index).padStart(2, "0") + ".zip";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    notice("zipStatus", "ZIP ready · " + items.length + " clips");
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
    (n / fps).toFixed(3) + "s · frame " + (n + 1) + " / " + frameCount;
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
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    e.preventDefault();
    stepFrames(
      (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? Math.round(fps) : 1),
    );
  }
});
async function exportSelected(separate) {
  if (busy || !source) return;
  const plan = selectedPlan();
  if (!plan.length) return;
  syncPrefix();
  const outputs = separate
    ? plan.map((s) => [{ ...s, transition: { kind: "cut", duration: 0 } }])
    : [plan];
  const settings = {
    id: source,
    crop: crop(),
    resolution: exportResolution(),
    filter: $("filter").value,
    hideCaptions: $("hideCaptions").checked,
  };
  setBusy(true);
  let completed = 0;
  try {
    for (const output of outputs) {
      $("status").textContent =
        "Rendering file " + (completed + 1) + " of " + outputs.length + "…";
      const d = await call("/export", { ...settings, segments: output }, true);
      addDownload(d);
      completed++;
    }
    notice("status", completed + " separate file(s) ready to download.");
  } catch (e) {
    notice("status", completed + " file(s) completed. " + e.message, true);
  } finally {
    setBusy(false);
  }
}
$("exportGroup").onclick = () => exportSelected(false);
$("exportSeparate").onclick = () => exportSelected(true);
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
    const response = await fetch("/editor-version.json", { cache: "no-store" });
    if (response.ok)
      $("updateNotice").hidden =
        (await response.json()).ui === $("editorVersion").textContent;
  } catch {
    /* The local service may be stopped. Keep the current edit open. */
  }
}
checkEditorVersion();
window.addEventListener("online", checkEditorVersion);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) checkEditorVersion();
});
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("/editor-worker.js").catch(() => {});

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
