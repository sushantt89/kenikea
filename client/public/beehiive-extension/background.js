// Talks to the WyeLee app (the page on Beehiive can't, because of browser
// cross-site rules). The app address and key live in config.json, made when
// the add-on is downloaded from the app's Settings page.

let cached;
async function config() {
  if (!cached) cached = await (await fetch(chrome.runtime.getURL("config.json"))).json();
  return cached;
}

async function api(path, options = {}) {
  const c = await config();
  return fetch(`${c.appUrl}/api/ext${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${c.key}`, ...(options.headers || {}) },
  });
}

async function failure(res) {
  const body = await res.json().catch(() => ({}));
  return new Error(body.error || `The app answered ${res.status}`);
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(out);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === "pending") {
        const res = await api("/pending");
        if (!res.ok) throw await failure(res);
        sendResponse({ ok: true, data: await res.json() });
      } else if (msg.type === "file") {
        const res = await api(`/files/${encodeURIComponent(msg.id)}`);
        if (!res.ok) throw await failure(res);
        sendResponse({
          ok: true,
          base64: toBase64(await res.arrayBuffer()),
          contentType: res.headers.get("content-type") || "application/octet-stream",
        });
      } else if (msg.type === "thumb") {
        const res = await api(`/files/${encodeURIComponent(msg.id)}/thumb`);
        if (res.status === 204) {
          sendResponse({ ok: true, dataUrl: null });
        } else if (!res.ok) {
          throw await failure(res);
        } else {
          sendResponse({ ok: true, dataUrl: `data:image/jpeg;base64,${toBase64(await res.arrayBuffer())}` });
        }
      } else if (msg.type === "delete") {
        const res = await api(`/files/${encodeURIComponent(msg.id)}`, { method: "DELETE" });
        if (!res.ok) throw await failure(res);
        sendResponse({ ok: true });
      } else if (msg.type === "removeJob") {
        const res = await api(`/jobs/${encodeURIComponent(msg.jobId)}/files`, { method: "DELETE" });
        if (!res.ok) throw await failure(res);
        sendResponse({ ok: true });
      } else if (msg.type === "add") {
        const res = await api(`/jobs/${encodeURIComponent(msg.jobId)}/files`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ photo: msg.photo, thumb: msg.thumb, filename: msg.filename }),
        });
        if (!res.ok) throw await failure(res);
        sendResponse({ ok: true });
      } else if (msg.type === "done") {
        const res = await api(`/files/${encodeURIComponent(msg.id)}/done`, { method: "POST" });
        if (!res.ok) throw await failure(res);
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false, error: "Unknown request" });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err.message || String(err) });
    }
  })();
  return true; // answer asynchronously
});
