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

// Beehiive sits behind a website security check (Cloudflare's "Just a
// moment..." page) that sometimes challenges requests coming from a server.
// It can't be passed from here, so the whole sync stops (like an expired
// login does) and the attachments stay in the app. Extends the session
// error only so the run aborts the same way.
export class BeehiiveBlockedError extends BeehiiveSessionError {}
const BLOCKED_MESSAGE =
  "Beehiive's security check blocked the upload from the server. Nothing was lost - try again later, or use Download all and upload by hand.";

const isChallengePage = (html) => /<title>\s*Just a moment/i.test(html) || /cf-chl|challenge-platform/i.test(html.slice(0, 5000));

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

const TOKEN_LIKE = "[A-Za-z0-9_\\-.]{20,}";

function extractToken(html) {
  const inputs = html.match(/<input\b[^>]*>/gi) || [];
  const byName = (n) => inputs.find((t) => attr(t, "name") === n);
  const tag = byName("upload[_token]") || byName("upload%5B_token%5D") || byName("_token");
  const fromInput = tag && attr(tag, "value");
  if (fromInput) return fromInput;

  // The token may be written into a script (e.g. an upload widget's params)
  // rather than a form field.
  const patterns = [
    new RegExp(`upload(?:\\[|%5B)_token(?:\\]|%5D)["']?\\s*[:=,]\\s*["'](${TOKEN_LIKE})["']`, "i"),
    new RegExp(`upload(?:\\[|%5B)_token(?:\\]|%5D)[^>]{0,200}?value=["'](${TOKEN_LIKE})["']`, "i"),
    new RegExp(`["']?_token["']?\\s*[:=]\\s*["'](${TOKEN_LIKE})["']`, "i"),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m) return m[1];
  }

  const meta = (html.match(/<meta\b[^>]*>/gi) || []).find((t) => /csrf/i.test(attr(t, "name") || ""));
  return (meta && attr(meta, "content")) || null;
}

// When no token is found, log what the page does contain (values hidden) so
// the real form can be located.
function describeMissingToken(url, html) {
  const mask = (t) => t.replace(/(["'=:]\s*)([A-Za-z0-9_\-.]{16,})/g, "$1<hidden>");
  const inputs = (html.match(/<input\b[^>]*>/gi) || []).map((t) => `${attr(t, "name") || "?"}[${attr(t, "type") || "text"}]`);
  const mentions = [];
  const re = /token|upload|attach/gi;
  let m;
  while ((m = re.exec(html)) && mentions.length < 12) {
    mentions.push(mask(html.slice(Math.max(0, m.index - 60), m.index + 90).replace(/\s+/g, " ")));
    re.lastIndex = m.index + 90;
  }
  console.log(
    `[beehiive-upload] no upload token found at ${url} (page ${html.length} chars). Inputs: ${inputs.join(", ") || "none"}.`
  );
  for (const x of mentions) console.log(`[beehiive-upload]   ...${x}...`);
}

function looksLoggedOut(html) {
  if (/<title[^>]*>\s*Job\s+\d+\s*<\/title>/i.test(html)) return false;
  return /<input[^>]+type=["']password["']/i.test(html) || /\blog\s?in\b/i.test(html.slice(0, 3000));
}

async function getPage(url, jar, ajax = false) {
  const res = await timedFetch(url, {
    redirect: "follow",
    headers: {
      "User-Agent": DESKTOP_UA,
      ...CLIENT_HINTS,
      Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      ...(ajax ? { "X-Requested-With": "XMLHttpRequest" } : {}),
      Cookie: jar.header(),
    },
  });
  jar.absorb(res);
  return res;
}

/** Opens the job's page (and the attachment pages) and returns the one-time upload token. */
async function fetchUploadToken(beehiiveJobId, jar) {
  // The job page's "Add" attachment link opens .../attachments/edit, which
  // is where the upload form (and its token) comes from.
  const urls = [
    `${ORIGIN}/jobs/${beehiiveJobId}`,
    `${ORIGIN}/jobs/${beehiiveJobId}/attachments/edit`,
    `${ORIGIN}/jobs/${beehiiveJobId}/attachments`,
  ];
  for (const [i, url] of urls.entries()) {
    const res = await getPage(url, jar, i > 0);
    if (res.status === 401 || (res.status === 403 && i === 0)) {
      console.log(`[beehiive-upload] login looks expired: ${url} -> ${res.status}, ended at ${res.url}`);
      throw new BeehiiveSessionError("Beehiive login has expired.");
    }
    if (res.status === 403) {
      console.log(`[beehiive-upload] ${url} -> 403 (the job page itself loaded fine)`);
      throw new Error("Beehiive won't let this account add attachments to this job (403) - is it closed in Beehiive?");
    }
    if (res.status === 404 && i === 0) throw new Error(`Beehiive has no job ${beehiiveJobId}.`);
    if (!res.ok) {
      const errHtml = await res.text().catch(() => "");
      if (isChallengePage(errHtml)) {
        console.log(`[beehiive-upload] ${url} -> ${res.status} security check page`);
        throw new BeehiiveBlockedError(BLOCKED_MESSAGE);
      }
      console.log(`[beehiive-upload] ${url} responded ${res.status}`);
      continue;
    }
    const html = await res.text();
    if (isChallengePage(html)) throw new BeehiiveBlockedError(BLOCKED_MESSAGE);
    const wrongHost = new URL(res.url).hostname !== HOST;
    if (wrongHost || (i === 0 && looksLoggedOut(html))) {
      console.log(
        `[beehiive-upload] login looks expired: ${url} -> ${res.status}, ended at ${res.url}` +
          (wrongHost ? " (redirected to another site)" : " (page looks like a login screen)")
      );
      throw new BeehiiveSessionError("Beehiive login has expired.");
    }
    const token = extractToken(html);
    if (token) return token;
    describeMissingToken(url, html);
  }
  throw new Error("Could not find the upload token on the Beehiive job page (details are in the server log).");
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
        // Same headers the site's own uploader (Dropzone) sends.
        Accept: "application/json",
        "Cache-Control": "no-cache",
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
    if (res.status === 401 || res.status === 403) {
      const raw = await res.text().catch(() => "");
      if (isChallengePage(raw) || res.headers.get("cf-mitigated")) {
        console.log(`[beehiive-upload] upload for job ${beehiiveJobId} hit the website security check (${res.status})`);
        throw new BeehiiveBlockedError(BLOCKED_MESSAGE);
      }
      const body = raw.replace(/\s+/g, " ").slice(0, 200);
      console.log(`[beehiive-upload] upload refused with ${res.status} for job ${beehiiveJobId}: ${body}`);
      if (res.status === 401) throw new BeehiiveSessionError("Beehiive login has expired.");
      throw new Error("Beehiive refused the upload (403).");
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location") || "";
      if (/login|auth\.beehiive\.com/i.test(location)) {
        console.log(`[beehiive-upload] upload redirected to ${location}`);
        throw new BeehiiveSessionError("Beehiive login has expired.");
      }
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
