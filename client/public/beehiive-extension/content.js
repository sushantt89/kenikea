// Runs on jobs.beehiive.com in YOUR logged-in browser. One button sends every
// attachment waiting in the WyeLee app to its Beehiive job, using Beehiive's
// own attachment form, then tells the app to remove each one.

(() => {
  if (window.top !== window || document.getElementById("wyelee-sync-host")) return;

  const send = (msg) =>
    chrome.runtime.sendMessage(msg).then((r) => {
      if (!r || !r.ok) throw new Error((r && r.error) || "No answer from the add-on");
      return r;
    });

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // A short pause between files and between jobs, so Beehiive isn't hit in a burst.
  const PAUSE_FILE_MS = 1000;
  const PAUSE_JOB_MS = 1500;
  const isChallenge = (html) => /<title>\s*Just a moment/i.test(html) || /challenge-platform/i.test(html.slice(0, 5000));

  // ---- Interface (inside a shadow root so Beehiive's styles can't touch it)
  const host = document.createElement("div");
  host.id = "wyelee-sync-host";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      * { box-sizing: border-box; font-family: system-ui, sans-serif; }
      .fab { position: fixed; right: 18px; bottom: 18px; z-index: 2147483647; background: #3f5efb; color: #fff;
        border: 0; border-radius: 999px; padding: 12px 18px; font-size: 14px; cursor: pointer; box-shadow: 0 4px 14px rgba(0,0,0,.25); }
      .panel { position: fixed; right: 18px; bottom: 70px; z-index: 2147483647; width: 360px; max-height: 70vh; overflow: auto;
        background: #fff; color: #1c2130; border-radius: 12px; padding: 16px; box-shadow: 0 8px 30px rgba(0,0,0,.3); display: none; }
      .panel.open { display: block; }
      h3 { margin: 0 0 8px; font-size: 16px; }
      .stats { display: flex; justify-content: space-between; align-items: baseline; margin: 10px 0 6px; font-size: 12px; color: #667085; }
      .stats b { font-size: 22px; color: #1c2130; }
      .segs { display: flex; gap: 3px; height: 12px; margin-bottom: 10px; }
      .seg { position: relative; flex: 1 1 0; min-width: 8px; background: #e4e7f0; border-radius: 6px; overflow: hidden; cursor: pointer; transition: transform .15s; }
      .seg:hover { transform: scaleY(1.6); }
      .seg i { display: block; height: 100%; width: 0; background: #3f5efb; transition: width .4s ease; }
      .seg.sending i { background: repeating-linear-gradient(45deg, #3f5efb, #3f5efb 8px, #7a90ff 8px, #7a90ff 16px); background-size: 22px 22px; animation: slide .8s linear infinite; }
      .seg.done i { background: #1fa971; width: 100% !important; }
      .seg.failed i { background: #e0455a; width: 100% !important; }
      .seg.skipped i { background: #98a1b3; width: 100% !important; }
      @keyframes slide { to { background-position: 22px 0; } }
      .thumb { cursor: zoom-in; }
      label.mini { display: inline-block; background: #eef0ff; color: #2f47d1; border-radius: 6px; padding: 3px 9px; font-size: 12px; cursor: pointer; }
      .pickrow .btns { display: flex; gap: 5px; align-items: center; }
      .lb { position: fixed; inset: 0; z-index: 2147483647; background: rgba(10,12,20,.94); display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 20px; }
      .lb[hidden] { display: none; }
      .lb .stage { flex: 1; min-height: 0; width: 100%; display: flex; align-items: center; justify-content: center; }
      .lb img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 4px; }
      .lb .pdfcard { color: #fff; text-align: center; font-size: 18px; }
      .lb .pdfcard button { margin-top: 12px; }
      .lb .cap { color: #cfd4e4; font-size: 13px; margin: 10px 0; }
      .lb .bar2 { display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; }
      .lb button { border: 0; border-radius: 8px; padding: 9px 16px; font-size: 14px; cursor: pointer; background: #eef0ff; color: #2f47d1; }
      .lb button.danger { background: #e0455a; color: #fff; }
      .lb .nav { position: absolute; top: 50%; transform: translateY(-50%); width: 44px; height: 64px; font-size: 26px; padding: 0; background: rgba(255,255,255,.15); color: #fff; }
      .lb .prev { left: 14px; }
      .lb .next { right: 14px; }
      .lb .x { position: absolute; top: 14px; right: 14px; width: 40px; height: 40px; padding: 0; font-size: 22px; background: rgba(255,255,255,.18); color: #fff; }
      li.flash { background: #eef0ff; transition: background .4s; }
      ul { list-style: none; margin: 8px 0; padding: 0; font-size: 13px; }
      li { display: flex; justify-content: space-between; gap: 8px; padding: 5px 0; border-bottom: 1px solid #eee; }
      .err { color: #9c2b3a; font-size: 12px; }
      .ok { color: #146c47; }
      .row { display: flex; gap: 8px; margin-top: 10px; }
      button.act { background: #3f5efb; color: #fff; border: 0; border-radius: 8px; padding: 8px 14px; cursor: pointer; }
      button.act:disabled { opacity: .5; cursor: default; }
      button.sec { background: #eef0ff; color: #2f47d1; border: 0; border-radius: 8px; padding: 8px 14px; cursor: pointer; }
      .muted { color: #667085; font-size: 12px; }
      li.pick { display: block; }
      .pickrow { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
      .pickrow label { cursor: pointer; }
      button.mini { background: #eef0ff; color: #2f47d1; border: 0; border-radius: 6px; padding: 3px 9px; font-size: 12px; cursor: pointer; }
      .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(64px, 1fr)); gap: 6px; margin: 8px 0 4px; }
      .thumb { aspect-ratio: 1; border: 1px solid #e4e7f0; border-radius: 6px; overflow: hidden; background: #f4f6fb;
        display: flex; align-items: center; justify-content: center; font-size: 10px; color: #667085; text-align: center; word-break: break-all; padding: 2px; }
      .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    </style>
    <button class="fab" id="fab">Send app attachments to Beehiive</button>
    <div class="panel" id="panel">
      <h3>Send attachments to Beehiive</h3>
      <div id="summary" class="muted">Checking the app...</div>
      <div class="stats" id="stats"></div>
      <div class="segs" id="segs"></div>
      <ul id="list"></ul>
      <div id="message" class="err"></div>
      <div class="row">
        <button class="act" id="start" disabled>Start</button>
        <button class="sec" id="pause" hidden>Pause</button>
        <button class="sec" id="stop" hidden>Stop</button>
        <button class="sec" id="close">Close</button>
      </div>
    </div>
    <div class="lb" id="lb" hidden>
      <button class="x" id="lbx" aria-label="Close">\u00d7</button>
      <button class="nav prev" id="lbprev" aria-label="Previous">\u2039</button>
      <button class="nav next" id="lbnext" aria-label="Next">\u203a</button>
      <div class="stage" id="lbstage"></div>
      <div class="cap" id="lbcap"></div>
      <div class="bar2"><button class="danger" id="lbdel">Delete</button><button id="lbclose">Close</button></div>
    </div>`;
  document.documentElement.appendChild(host);

  const $ = (id) => root.getElementById(id);
  let jobs = [];
  let running = false;
  let finished = false; // a run just ended and its results are showing
  let paused = false;
  let stopRequested = false;
  let startedAt = 0;
  const unticked = new Set(); // job ids left out of this run
  const previewing = new Set(); // job ids whose files are shown
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const selectedJobs = () => jobs.filter((j) => !unticked.has(j.id));
  const fileCount = (list) => list.reduce((n, j) => n + j.files.length, 0);

  function setMessage(text) {
    $("message").textContent = text || "";
  }

  const rowState = (row) => row.state || "waiting";

  function formatLeft(seconds) {
    if (seconds < 60) return `about ${Math.max(1, Math.round(seconds))}s left`;
    return `about ${Math.round(seconds / 60)} min left`;
  }

  // The segmented bar: one segment per job (wider = more files). Hover for
  // the job, click to jump to its row.
  function drawBar(done, total, rows) {
    const stats = $("stats");
    const segs = $("segs");
    segs.textContent = "";
    stats.textContent = "";
    if (!rows || !total) return;

    const pct = Math.round((done / total) * 100);
    const big = document.createElement("b");
    big.textContent = `${pct}%`;
    const small = document.createElement("span");
    let eta = "";
    if (running && done > 0 && startedAt) {
      const perFile = (Date.now() - startedAt) / done;
      eta = ` \u00b7 ${formatLeft(((total - done) * perFile) / 1000)}`;
    }
    small.textContent = `${done} of ${plural(total, "file")}${paused ? " \u00b7 paused" : ""}${eta}`;
    stats.append(big, small);

    rows.forEach((row, idx) => {
      const seg = document.createElement("div");
      const state = rowState(row);
      seg.className = `seg ${state}`;
      seg.style.flexGrow = Math.max(1, row.total);
      seg.title = `${row.label} \u2013 ${row.sent}/${row.total} sent (${state})`;
      const fill = document.createElement("i");
      fill.style.width = `${row.total ? Math.round((row.sent / row.total) * 100) : 0}%`;
      seg.appendChild(fill);
      seg.addEventListener("click", () => {
        const li = $("list").querySelectorAll("li")[idx];
        if (!li) return;
        li.scrollIntoView({ block: "nearest", behavior: "smooth" });
        li.classList.add("flash");
        setTimeout(() => li.classList.remove("flash"), 900);
      });
      segs.appendChild(seg);
    });
  }

  function render(done = 0, total = 0, rows = null) {
    drawBar(done, total, rows);
    const list = $("list");
    list.textContent = "";
    for (const row of rows || jobs.map((j) => ({ label: j.beehiiveId || j.title, text: `${j.files.length} file(s)` }))) {
      const li = document.createElement("li");
      const a = document.createElement("span");
      a.textContent = row.label;
      const b = document.createElement("span");
      b.textContent = row.text;
      if (row.cls) b.className = row.cls;
      li.append(a, b);
      list.appendChild(li);
      if (row.error) {
        const e = document.createElement("div");
        e.className = "err";
        e.textContent = row.error;
        list.appendChild(e);
      }
    }
  }

  // ---- Shrink a picked photo like the app does (1600px JPEG + small preview)
  async function loadBitmap(file) {
    if (typeof createImageBitmap === "function") {
      try {
        return await createImageBitmap(file, { imageOrientation: "from-image" });
      } catch {
        // fall back below
      }
    }
    const url = URL.createObjectURL(file);
    try {
      return await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("unreadable"));
        img.src = url;
      });
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }
  }
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(new Error("unreadable"));
      reader.readAsDataURL(blob);
    });
  }
  async function renderJpeg(bitmap, maxSide, quality) {
    const w = bitmap.width || bitmap.naturalWidth;
    const h = bitmap.height || bitmap.naturalHeight;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw new Error("unreadable");
    return blobToBase64(blob);
  }
  async function prepareFile(file) {
    if (file.type === "application/pdf" || /\.pdf$/i.test(file.name || "")) {
      if (file.size > 8 * 1024 * 1024) throw new Error("A PDF is too large (8 MB max).");
      return { photo: await blobToBase64(file), filename: file.name || "document.pdf" };
    }
    let bitmap;
    try {
      bitmap = await loadBitmap(file);
    } catch {
      throw new Error("A photo could not be read.");
    }
    try {
      return { photo: await renderJpeg(bitmap, 1600, 0.8), thumb: await renderJpeg(bitmap, 320, 0.7) };
    } finally {
      if (bitmap.close) bitmap.close();
    }
  }

  async function addFiles(job, fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    let added = 0;
    let lastError = "";
    setMessage(`Adding ${plural(files.length, "file")}...`);
    for (const file of files) {
      try {
        const data = await prepareFile(file);
        await send({ type: "add", jobId: job.id, ...data });
        added += 1;
      } catch (err) {
        lastError = err.message;
      }
    }
    await loadPending();
    setMessage(lastError ? `${added} added. ${lastError}` : `${plural(added, "file")} added.`);
  }

  // ---- Full-screen viewer
  let viewer = null; // { job, index, url, deleteArmed }
  let armTimer = null;

  function closeViewer() {
    $("lb").hidden = true;
    if (viewer && viewer.url) URL.revokeObjectURL(viewer.url);
    viewer = null;
    $("lbstage").textContent = "";
  }

  async function showViewer(job, index) {
    if (!job.files.length) return closeViewer();
    index = (index + job.files.length) % job.files.length;
    if (viewer && viewer.url) URL.revokeObjectURL(viewer.url);
    viewer = { job, index, url: null, deleteArmed: false };
    const file = job.files[index];
    $("lb").hidden = false;
    $("lbdel").textContent = "Delete";
    $("lbcap").textContent = `${file.name}  (${index + 1} of ${job.files.length})`;
    $("lbstage").textContent = "Loading...";
    $("lbstage").style.color = "#fff";
    const hasMany = job.files.length > 1;
    $("lbprev").hidden = !hasMany;
    $("lbnext").hidden = !hasMany;
    try {
      const { base64, contentType } = await send({ type: "file", id: file.id });
      if (!viewer || viewer.job !== job || viewer.index !== index) return; // moved on meanwhile
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      viewer.url = URL.createObjectURL(new Blob([bytes], { type: contentType }));
      $("lbstage").textContent = "";
      if (/pdf/i.test(contentType)) {
        const card = document.createElement("div");
        card.className = "pdfcard";
        card.textContent = "PDF document";
        const open = document.createElement("button");
        open.textContent = "Open PDF in a new tab";
        const url = viewer.url;
        open.addEventListener("click", () => window.open(url, "_blank"));
        card.appendChild(document.createElement("br"));
        card.appendChild(open);
        $("lbstage").appendChild(card);
      } else {
        const img = document.createElement("img");
        img.src = viewer.url;
        $("lbstage").appendChild(img);
      }
    } catch (err) {
      $("lbstage").textContent = err.message;
    }
  }

  async function deleteViewed() {
    if (!viewer) return;
    if (!viewer.deleteArmed) {
      viewer.deleteArmed = true;
      $("lbdel").textContent = "Click again to delete";
      clearTimeout(armTimer);
      armTimer = setTimeout(() => {
        if (viewer) {
          viewer.deleteArmed = false;
          $("lbdel").textContent = "Delete";
        }
      }, 3000);
      return;
    }
    const { job, index } = viewer;
    const file = job.files[index];
    try {
      await send({ type: "delete", id: file.id });
    } catch (err) {
      setMessage(err.message);
      return;
    }
    job.files.splice(index, 1);
    if (job.files.length) showViewer(job, Math.min(index, job.files.length - 1));
    else closeViewer();
    loadPending(); // refresh counts and the list
  }

  $("lbx").addEventListener("click", closeViewer);
  $("lbclose").addEventListener("click", closeViewer);
  $("lbdel").addEventListener("click", deleteViewed);
  $("lbprev").addEventListener("click", () => viewer && showViewer(viewer.job, viewer.index - 1));
  $("lbnext").addEventListener("click", () => viewer && showViewer(viewer.job, viewer.index + 1));
  document.addEventListener("keydown", (e) => {
    if (!viewer) return;
    if (e.key === "Escape") closeViewer();
    else if (e.key === "ArrowLeft") showViewer(viewer.job, viewer.index - 1);
    else if (e.key === "ArrowRight") showViewer(viewer.job, viewer.index + 1);
  });

  function updatePickSummary() {
    const chosen = selectedJobs();
    $("summary").textContent = jobs.length
      ? `${plural(jobs.length, "job")} waiting (${plural(fileCount(jobs), "file")}).`
      : "Nothing waiting in the app.";
    $("start").textContent = chosen.length
      ? `Send ${plural(chosen.length, "job")} (${plural(fileCount(chosen), "file")})`
      : "Select a job";
    $("start").disabled = chosen.length === 0 || running;
  }

  async function fillThumbs(job, grid) {
    for (const [fileIndex, file] of job.files.entries()) {
      const cell = document.createElement("div");
      cell.className = "thumb";
      cell.title = `${file.name} - click to view`;
      cell.addEventListener("click", () => showViewer(job, fileIndex));
      cell.textContent = "...";
      grid.appendChild(cell);
      send({ type: "thumb", id: file.id })
        .then((r) => {
          cell.textContent = "";
          if (r.dataUrl) {
            const img = document.createElement("img");
            img.src = r.dataUrl;
            cell.appendChild(img);
          } else {
            cell.textContent = /pdf/i.test(file.contentType || file.name) ? "PDF" : "file";
          }
        })
        .catch(() => {
          cell.textContent = "?";
        });
    }
  }

  function renderPick() {
    const list = $("list");
    list.textContent = "";
    $("stats").textContent = "";
    $("segs").textContent = "";
    for (const job of jobs) {
      const li = document.createElement("li");
      li.className = "pick";
      const row = document.createElement("div");
      row.className = "pickrow";

      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !unticked.has(job.id);
      box.addEventListener("change", () => {
        if (box.checked) unticked.delete(job.id);
        else unticked.add(job.id);
        updatePickSummary();
      });
      const name = document.createElement("strong");
      name.textContent = ` ${job.beehiiveId || job.title} `;
      const count = document.createElement("span");
      count.className = "muted";
      count.textContent = plural(job.files.length, "file");
      label.append(box, name, count);

      const toggle = document.createElement("button");
      toggle.className = "mini";
      toggle.textContent = previewing.has(job.id) ? "Hide" : "Preview";
      toggle.addEventListener("click", () => {
        if (previewing.has(job.id)) previewing.delete(job.id);
        else previewing.add(job.id);
        renderPick();
      });
      const add = document.createElement("label");
      add.className = "mini";
      add.textContent = "Add";
      const pick = document.createElement("input");
      pick.type = "file";
      pick.multiple = true;
      pick.accept = "image/*,application/pdf,.pdf";
      pick.hidden = true;
      pick.addEventListener("change", () => {
        const chosen = pick.files;
        addFiles(job, chosen).finally(() => {
          pick.value = "";
        });
      });
      add.appendChild(pick);

      const btns = document.createElement("div");
      btns.className = "btns";
      const remove = document.createElement("button");
      remove.className = "mini";
      remove.textContent = "Remove";
      remove.title = "Take this job off the list (deletes its waiting attachments from the app; the job stays)";
      let armed = false;
      remove.addEventListener("click", async () => {
        if (!armed) {
          armed = true;
          remove.textContent = "Sure?";
          setTimeout(() => {
            armed = false;
            remove.textContent = "Remove";
          }, 3000);
          return;
        }
        try {
          await send({ type: "removeJob", jobId: job.id });
          previewing.delete(job.id);
          await loadPending();
          setMessage(`${job.beehiiveId || job.title} taken off the list.`);
        } catch (err) {
          setMessage(err.message);
        }
      });
      btns.append(add, toggle, remove);
      row.append(label, btns);
      li.appendChild(row);

      if (previewing.has(job.id)) {
        const grid = document.createElement("div");
        grid.className = "grid";
        li.appendChild(grid);
        fillThumbs(job, grid);
      }
      list.appendChild(li);
    }
    updatePickSummary();
  }

  async function loadPending() {
    try {
      const { data } = await send({ type: "pending" });
      jobs = data.jobs;
      for (const id of [...unticked, ...previewing]) {
        if (!jobs.some((j) => j.id === id)) {
          unticked.delete(id);
          previewing.delete(id);
        }
      }
      $("fab").textContent = jobs.length
        ? `Send app attachments to Beehiive (${jobs.length})`
        : "Send app attachments to Beehiive";
      setMessage("");
      renderPick();
    } catch (err) {
      jobs = [];
      $("summary").textContent = "Could not reach the app.";
      setMessage(err.message);
      $("start").disabled = true;
      $("list").textContent = "";
    }
  }

  async function getToken(beehiiveId) {
    const res = await fetch(`/jobs/${beehiiveId}/attachments/edit`, { credentials: "same-origin" });
    const html = await res.text();
    if (isChallenge(html)) throw Object.assign(new Error("Beehiive is showing its security check. Reload this page, pass it, and press Start again."), { stop: true });
    if (res.redirected && /login/i.test(res.url)) throw Object.assign(new Error("You are logged out of Beehiive - log in and try again."), { stop: true });
    if (!res.ok) throw new Error(`Beehiive's attachments page answered ${res.status}.`);
    const input = new DOMParser().parseFromString(html, "text/html").querySelector('input[name="upload[_token]"]');
    if (!input || !input.value) throw new Error("Could not find the upload form on this job's attachments page.");
    return input.value;
  }

  async function uploadOne(beehiiveId, token, file) {
    const { base64, contentType } = await send({ type: "file", id: file.id });
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const form = new FormData();
    form.append("upload[_token]", token);
    form.append("upload[file]", new Blob([bytes], { type: contentType }), file.name);
    const res = await fetch(`/jobs/${beehiiveId}/attachments/attach`, {
      method: "POST",
      body: form,
      credentials: "same-origin",
      headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
    });
    const text = await res.text();
    if (isChallenge(text)) throw Object.assign(new Error("Beehiive is showing its security check. Reload this page, pass it, and press Start again."), { stop: true });
    if (res.redirected && /login/i.test(res.url)) throw Object.assign(new Error("You are logged out of Beehiive - log in and try again."), { stop: true });
    if (!res.ok) throw new Error(`Beehiive refused the file (${res.status}).`);
    try {
      const body = JSON.parse(text);
      if (body && (body.error || body.errors || body.success === false)) throw new Error(`Beehiive refused the file: ${String(body.error || JSON.stringify(body.errors)).slice(0, 120)}`);
    } catch (err) {
      if (err instanceof SyntaxError) return; // not JSON - fine
      throw err;
    }
  }

  // Waits while paused; false once Stop has been pressed.
  async function gate() {
    while (paused && !stopRequested) await sleep(200);
    return !stopRequested;
  }

  async function run() {
    running = true;
    paused = false;
    stopRequested = false;
    startedAt = Date.now();
    $("start").hidden = true;
    $("pause").hidden = false;
    $("pause").textContent = "Pause";
    $("stop").hidden = false;
    setMessage("");
    const chosen = selectedJobs();
    const total = fileCount(chosen);
    const rows = chosen.map((j) => ({ label: j.beehiiveId || j.title, text: "Waiting", state: "waiting", sent: 0, total: j.files.length }));
    let done = 0;
    let stopped = "";
    render(done, total, rows);

    for (const [i, job] of chosen.entries()) {
      const row = rows[i];
      if (!(await gate())) stopped = stopped || "Stopped. Nothing was lost - what wasn't sent is still in the app.";
      if (stopped) {
        row.text = "Not sent";
        continue;
      }
      if (!job.beehiiveId) {
        row.text = "Skipped";
        row.state = "skipped";
        row.error = "No Beehiive job ID in this job's title.";
        render(done, total, rows);
        continue;
      }
      row.text = "Sending...";
      row.state = "sending";
      render(done, total, rows);
      try {
        const token = await getToken(job.beehiiveId);
        for (const file of job.files) {
          if (!(await gate())) {
            stopped = stopped || "Stopped. Nothing was lost - what wasn't sent is still in the app.";
            break;
          }
          try {
            await uploadOne(job.beehiiveId, token, file);
            await send({ type: "done", id: file.id });
            row.sent += 1;
            done += 1;
          } catch (err) {
            if (err.stop) throw err;
            row.error = err.message;
          }
          row.text = `${row.sent}/${row.total}`;
          render(done, total, rows);
          await sleep(PAUSE_FILE_MS);
        }
        const all = row.sent === row.total;
        row.text = all ? "Done" : stopped ? `${row.sent}/${row.total} - stopped` : `${row.sent}/${row.total} - some failed`;
        row.cls = all ? "ok" : "";
        row.state = all ? "done" : stopped ? "waiting" : "failed";
      } catch (err) {
        row.text = "Failed";
        row.state = "failed";
        row.error = err.message;
        if (err.stop) stopped = err.message;
      }
      render(done, total, rows);
      await sleep(PAUSE_JOB_MS);
    }

    running = false;
    paused = false;
    $("pause").hidden = true;
    $("stop").hidden = true;
    $("start").hidden = false;
    render(done, total, rows);
    if (stopped) setMessage(stopped);
    $("summary").textContent = `${done} of ${plural(total, "file")} sent.`;
    finished = true;
    $("start").disabled = false;
    $("start").textContent = "Back to the list";
    try {
      const { data } = await send({ type: "pending" });
      $("fab").textContent = data.jobs.length
        ? `Send app attachments to Beehiive (${data.jobs.length})`
        : "Send app attachments to Beehiive";
    } catch {
      // not important
    }
  }

  $("fab").addEventListener("click", () => {
    $("panel").classList.toggle("open");
    if ($("panel").classList.contains("open") && !running) {
      finished = false;
      loadPending();
    }
  });
  $("close").addEventListener("click", () => $("panel").classList.remove("open"));
  $("pause").addEventListener("click", () => {
    paused = !paused;
    $("pause").textContent = paused ? "Resume" : "Pause";
  });
  $("stop").addEventListener("click", () => {
    stopRequested = true;
    paused = false;
  });
  $("start").addEventListener("click", () => {
    if (running) return;
    if (finished) {
      finished = false;
      loadPending(); // back to the list of what is still waiting
    } else if (selectedJobs().length) {
      run();
    }
  });

  loadPending();
})();
