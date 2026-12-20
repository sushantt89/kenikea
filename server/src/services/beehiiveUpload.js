import { loadSessionCookieHeader } from "./beehiiveSession.js";

// Uploads attachments to a Beehiive job the same way the website's own
// "attach" form does (POST /jobs/<id>/attachments/attach with a one-time
// form token + the file), using the logged-in Beehiive session saved when a
// login link was followed (see beehiiveSession.js).

const HOST = "jobs.beehiive.com";
const ORIGIN = `https://${HOST}`;
const TIMEOUT_MS = 60000;

const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const CLIENT_HINTS = {
  "sec-ch-ua": '"Chromium";v="128", "Not;A=Brand";v="24", "Google Chrome";v="128"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
};

export class BeehiiveSessionError extends Error {}

// A tiny cookie jar: starts from the saved session and picks up any
// refreshed cookies Beehiive sends back, for the rest of one job's uploads.
class Jar {
  constructor(header) {
    this.map = new Map();
    for (const part of (header || "").split(/;\s*/)) {
      const i = part.indexOf("=");
      if (i > 0) this.map.set(part.slice(0, i), part.slice(i + 1));
    }
  }
  absorb(res) {
    const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const c of list) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      if (i > 0) this.map.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
  }
  header() {
    return [...this.map].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

async function timedFetch(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    throw new Error(err.name === "AbortError" ? "Beehiive took too long to respond." : `Could not reach Beehiive: ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
  return m ? (m[2] ?? m[3]) : null;
}

function extractToken(html) {
  const inputs = html.match(/<input\b[^>]*>/gi) || [];
  const byName = (n) => inputs.find((t) => attr(t, "name") === n);
  const tag = byName("upload[_token]") || byName("_token");
  const fromInput = tag && attr(tag, "value");
  if (fromInput) return fromInput;
  const meta = (html.match(/<meta\b[^>]*>/gi) || []).find((t) => /csrf/i.test(attr(t, "name") || ""));
  return (meta && attr(meta, "content")) || null;
}

function looksLoggedOut(html) {
  if (/<title[^>]*>\s*Job\s+\d+\s*<\/title>/i.test(html)) return false;
  return /<input[^>]+type=["']password["']/i.test(html) || /\blog\s?in\b/i.test(html.slice(0, 3000));
}

/** Opens the job's page and returns the one-time upload token. */
async function fetchUploadToken(beehiiveJobId, jar) {
  const res = await timedFetch(`${ORIGIN}/jobs/${beehiiveJobId}`, {
    redirect: "follow",
    headers: {
      "User-Agent": DESKTOP_UA,
      ...CLIENT_HINTS,
      Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      Cookie: jar.header(),
    },
  });
  jar.absorb(res);
  if (res.status === 401 || res.status === 403) throw new BeehiiveSessionError("Beehiive login has expired.");
  if (res.status === 404) throw new Error(`Beehiive has no job ${beehiiveJobId}.`);
  if (!res.ok) throw new Error(`Beehiive job page returned ${res.status}.`);
  const html = await res.text();
  if (new URL(res.url).hostname !== HOST || looksLoggedOut(html)) {
    throw new BeehiiveSessionError("Beehiive login has expired.");
  }
  const token = extractToken(html);
  if (!token) throw new Error("Could not find the upload token on the Beehiive job page.");
  return token;
}

/**
 * Starts an upload session for one Beehiive job: loads the saved login once,
 * then returns an `upload(file)` function.
 */
export async function openJobUploader(beehiiveJobId) {
  const cookieHeader = await loadSessionCookieHeader(HOST);
  if (!cookieHeader) {
    throw new BeehiiveSessionError("Not logged in to Beehiive - open a Beehiive login link in the app first.");
  }
  const jar = new Jar(cookieHeader);
  let token = await fetchUploadToken(beehiiveJobId, jar);

  async function post({ data, filename, contentType }) {
    const form = new FormData();
    form.append("upload[_token]", token);
    form.append("upload[file]", new Blob([data], { type: contentType }), filename);
    const res = await timedFetch(`${ORIGIN}/jobs/${beehiiveJobId}/attachments/attach`, {
      method: "POST",
      body: form,
      redirect: "manual",
      headers: {
        "User-Agent": DESKTOP_UA,
        ...CLIENT_HINTS,
        Accept: "*/*",
        "Accept-Language": "en-US,en;q=0.9",
        Origin: ORIGIN,
        Referer: `${ORIGIN}/jobs/${beehiiveJobId}`,
        "X-Requested-With": "XMLHttpRequest",
        Cookie: jar.header(),
      },
    });
    jar.absorb(res);
    return res;
  }

  return async function upload(file) {
    let res = await post(file);
    // The form token can go stale - fetch a fresh one and try once more.
    if (res.status === 419 || res.status === 422) {
      token = await fetchUploadToken(beehiiveJobId, jar);
      res = await post(file);
    }
    if (res.status === 401 || res.status === 403) throw new BeehiiveSessionError("Beehiive login has expired.");
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location") || "";
      if (/login|auth\.beehiive\.com/i.test(location)) throw new BeehiiveSessionError("Beehiive login has expired.");
      return; // a normal redirect back to the job page = accepted
    }
    if (!res.ok) throw new Error(`Beehiive refused the file (${res.status}).`);
    const type = res.headers.get("content-type") || "";
    if (type.includes("json")) {
      const body = await res.json().catch(() => null);
      if (body && (body.error || body.errors || body.success === false || body.status === "error")) {
        throw new Error(`Beehiive refused the file: ${String(body.error || JSON.stringify(body.errors || body)).slice(0, 160)}`);
      }
    }
  };
}
