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
      .bar { height: 8px; background: #e4e7f0; border-radius: 6px; overflow: hidden; margin: 8px 0; }
      .bar div { height: 100%; width: 0; background: #3f5efb; transition: width .3s; }
      ul { list-style: none; margin: 8px 0; padding: 0; font-size: 13px; }
      li { display: flex; justify-content: space-between; gap: 8px; padding: 5px 0; border-bottom: 1px solid #eee; }
      .err { color: #9c2b3a; font-size: 12px; }
      .ok { color: #146c47; }
      .row { display: flex; gap: 8px; margin-top: 10px; }
      button.act { background: #3f5efb; color: #fff; border: 0; border-radius: 8px; padding: 8px 14px; cursor: pointer; }
      button.act:disabled { opacity: .5; cursor: default; }
      button.sec { background: #eef0ff; color: #2f47d1; border: 0; border-radius: 8px; padding: 8px 14px; cursor: pointer; }
      .muted { color: #667085; font-size: 12px; }
    </style>
    <button class="fab" id="fab">Send app attachments to Beehiive</button>
    <div class="panel" id="panel">
      <h3>Send attachments to Beehiive</h3>
      <div id="summary" class="muted">Checking the app...</div>
      <div class="bar"><div id="bar"></div></div>
      <ul id="list"></ul>
      <div id="message" class="err"></div>
      <div class="row">
        <button class="act" id="start" disabled>Start</button>
        <button class="sec" id="close">Close</button>
      </div>
    </div>`;
  document.documentElement.appendChild(host);

  const $ = (id) => root.getElementById(id);
  let jobs = [];
  let running = false;

  function setMessage(text) {
    $("message").textContent = text || "";
  }

  function render(done = 0, total = 0, rows = null) {
    $("bar").style.width = total ? `${Math.round((done / total) * 100)}%` : "0";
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

  async function loadPending() {
    try {
      const { data } = await send({ type: "pending" });
      jobs = data.jobs;
      const files = jobs.reduce((n, j) => n + j.files.length, 0);
      $("fab").textContent = files ? `Send app attachments to Beehiive (${files})` : "Send app attachments to Beehiive";
      $("summary").textContent = files
        ? `${files} file(s) waiting in ${jobs.length} job(s).`
        : "Nothing waiting in the app.";
      $("start").disabled = files === 0 || running;
      render();
      setMessage("");
    } catch (err) {
      jobs = [];
      $("summary").textContent = "Could not reach the app.";
      setMessage(err.message);
      $("start").disabled = true;
      render();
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

  async function run() {
    running = true;
    $("start").disabled = true;
    setMessage("");
    const total = jobs.reduce((n, j) => n + j.files.length, 0);
    const rows = jobs.map((j) => ({ label: j.beehiiveId || j.title, text: "Waiting", sent: 0, total: j.files.length }));
    let done = 0;
    let stopped = "";
    render(done, total, rows);

    for (const [i, job] of jobs.entries()) {
      const row = rows[i];
      if (stopped) {
        row.text = "Not sent";
        continue;
      }
      if (!job.beehiiveId) {
        row.text = "Skipped";
        row.error = "No Beehiive job ID in this job's title.";
        render(done, total, rows);
        continue;
      }
      row.text = "Sending...";
      render(done, total, rows);
      try {
        const token = await getToken(job.beehiiveId);
        for (const file of job.files) {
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
          await sleep(300);
        }
        row.text = row.sent === row.total ? "Done" : `${row.sent}/${row.total} - some failed`;
        row.cls = row.sent === row.total ? "ok" : "";
      } catch (err) {
        row.text = "Failed";
        row.error = err.message;
        if (err.stop) stopped = err.message;
      }
      render(done, total, rows);
    }

    running = false;
    if (stopped) setMessage(stopped);
    $("summary").textContent = `${done} of ${total} file(s) sent.`;
    $("start").disabled = false;
    $("start").textContent = "Run again";
    try {
      const { data } = await send({ type: "pending" });
      const left = data.jobs.reduce((n, j) => n + j.files.length, 0);
      $("fab").textContent = left ? `Send app attachments to Beehiive (${left})` : "Send app attachments to Beehiive";
    } catch {
      // not important
    }
  }

  $("fab").addEventListener("click", () => {
    $("panel").classList.toggle("open");
    if ($("panel").classList.contains("open") && !running) loadPending();
  });
  $("close").addEventListener("click", () => $("panel").classList.remove("open"));
  $("start").addEventListener("click", () => {
    if (!running) {
      // Reload the list first so "Run again" only covers what is still waiting.
      loadPending().then(() => jobs.length && run());
    }
  });

  loadPending();
})();
