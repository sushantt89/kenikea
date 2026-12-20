import { google } from "googleapis";
import crypto from "crypto";
import { getAppOrigin } from "../utils/appOrigin.js";
import { WORK_AREA_COLOR_IDS, timezoneForWorkArea } from "../utils/workAreas.js";
import { formatAssignedTitle } from "../utils/jobTitle.js";
import { cleanAddress } from "../utils/address.js";

/**
 * Adds an assignment to the team's Google Calendar. This uses a single
 * OAuth2 refresh token for the business's own Google account - it does NOT
 * ask each worker to connect their own account, which would need a much
 * bigger OAuth setup per worker.
 *
 * A job's team can change (auto-assign fills it, a worker is added/removed
 * by hand) and its details can be edited - syncAssignmentEvents() below
 * updates the existing event(s) IN PLACE: workers who already have an invite
 * keep it (and their Yes/No), only newly added workers are invited, removed
 * workers are taken off, and an edit just refreshes the event's text.
 *
 * A worker is NOT invited until their payout is entered - a team can be
 * assigned and edited freely before that, but nobody is notified via
 * calendar until their pay is actually settled (see syncAssignmentEvents).
 * How invites are split depends on whether workers are paid the same:
 *   - same amount -> workers share ONE event, the pay line shows that one
 *     amount ("Worker payout: $30.00").
 *   - a different amount -> that worker gets their OWN PERSONAL event (only
 *     they're invited to it), the pay line shows just their own figure.
 *     Google Calendar has no way to show different text to different
 *     attendees on a single shared event, so this is the only way a
 *     worker never sees what a teammate is being paid. The admin isn't
 *     affected either way - the app's own Jobs tab always shows the full
 *     pay breakdown (IKEA payout, GST, admin cut, every worker's payout,
 *     profit) regardless of which path ran; only the calendar invite
 *     itself is limited to a bare worker-payout figure.
 *
 * The event is also colored by the job's own work area (see
 * utils/workAreas.js) so a shared calendar reads at a glance which area
 * each job belongs to, independent of who ends up assigned to it.
 *
 * If the required env vars aren't set, every function here becomes a
 * harmless no-op that reports "not configured" - the rest of the app
 * still works fine without Google Calendar wired up.
 */

let cachedClient = null;

function isConfigured() {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN
  );
}

function getClient() {
  if (cachedClient) return cachedClient;

  const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET
  );
  oauth2Client.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });

  cachedClient = google.calendar({ version: "v3", auth: oauth2Client });
  return cachedClient;
}

// Counts every Calendar API call (by kind) so the server log can show what
// is using Google's per-minute allowance. A summary of the last 60 seconds is
// logged whenever Google reports a quota/rate-limit error, and as a heads-up
// when the app itself passes 150 calls in a minute (at most once a minute).
const recentCalls = [];
let lastBusyWarning = 0;

function callSummary() {
  const cutoff = Date.now() - 60 * 1000;
  while (recentCalls.length && recentCalls[0].at < cutoff) recentCalls.shift();
  const byKind = {};
  for (const c of recentCalls) byKind[c.kind] = (byKind[c.kind] || 0) + 1;
  return { total: recentCalls.length, ...byKind };
}

function recordCall(kind) {
  recentCalls.push({ at: Date.now(), kind });
  const summary = callSummary();
  if (summary.total > 150 && Date.now() - lastBusyWarning > 60 * 1000) {
    lastBusyWarning = Date.now();
    console.warn("[googleCalendar] busy - Calendar API calls in the last 60s:", JSON.stringify(summary));
  }
}

function logQuotaHit(kind, err) {
  console.warn(
    `[googleCalendar] quota/rate limit on ${kind}: ${err.message} - calls in the last 60s: ${JSON.stringify(callSummary())}`
  );
}

// Google caps Calendar API calls per minute. When that's hit, the call fails
// with a 403/429 "quota exceeded" error - retried a few times with a growing
// pause (it clears within seconds), so an assignment doesn't fail just
// because the background decline check happened to use up the minute.
function isRateLimitError(err) {
  const msg = String(err?.message || "");
  return err?.code === 429 || /quota|rate limit|ratelimit|too many requests/i.test(msg);
}

async function withRetry(fn, attempts = 4) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (isRateLimitError(err)) logQuotaHit("a call (attempt " + (i + 1) + ")", err);
      if (!isRateLimitError(err) || i >= attempts - 1) throw err;
      await new Promise((resolve) => setTimeout(resolve, 1500 * 2 ** i + Math.random() * 500));
    }
  }
}

function defaultStart() {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return d;
}

/**
 * Looks up the manually-entered payout for `worker` on `job`, from
 * job.assignedWorkers (works whether job.assignedWorkers[].worker is a
 * populated doc or a plain ObjectId).
 */
function payoutFor(job, worker) {
  const entry = (job.assignedWorkers || []).find((a) => {
    const id = a.worker?._id ?? a.worker;
    return String(id) === String(worker._id);
  });
  return entry?.payout ?? null;
}

/**
 * job.description is built by the scraper (or typed by hand) as one flowing
 * paragraph - several short facts joined with ". " (see scraper.js's
 * descriptionParts, e.g. "Products: A; B; C. Estimated duration: 106 mins.
 * Order #: 12345."). This splits it back into those individual facts so the
 * calendar event can show one bullet per item instead of a wall of text.
 * Splitting on a period+space that's followed by a capital letter or digit
 * targets exactly that join separator (a decimal amount like "$100.00"
 * has no space after its internal period, so it's never split apart) and
 * still degrades gracefully into plain sentence-splitting on descriptions
 * that aren't in that shape (e.g. from the generic HTML/JSON scraper
 * fallbacks, or typed by hand) - reads fine as a bulleted list either way.
 * Any "Customer: ..." fact already embedded in the text is dropped, since
 * the event builds its own dedicated Customer section straight from
 * job.customer instead (see buildDescription below).
 */
function descriptionBullets(text) {
  if (!text) return [];
  return text
    .split(/\.\s+(?=[A-Z0-9])/)
    .map((s) => s.trim().replace(/\.+$/, ""))
    .filter(Boolean)
    .filter((s) => !/^customer:/i.test(s));
}

// A line starting with this (never visible - it's stripped in
// formatDescriptionHtml) is shown bold in the calendar description.
const BOLD_MARK = "\u0001";

// A line starting with this is a link: LINK_MARK + url + LINK_SEP + label.
const LINK_MARK = "\u0002";
const LINK_SEP = "\u0003";

const escapeHtml = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Google Calendar descriptions can contain basic HTML (<b>, <br>, ...), and
// plain text can't be bold - so the finished description is written as
// HTML: every line HTML-escaped, joined with <br>, group headings in <b>.
function formatDescriptionHtml(lines) {
  return lines
    .map((line) => {
      if (line.startsWith(BOLD_MARK)) return `<b>${escapeHtml(line.slice(1))}</b>`;
      if (line.startsWith(LINK_MARK)) {
        const [url, label] = line.slice(1).split(LINK_SEP);
        return `<a href="${escapeHtml(url).replace(/"/g, "&quot;")}">${escapeHtml(label || url)}</a>`;
      }
      const html = escapeHtml(line);
      // Like the job page: the note in brackets after a product code,
      // e.g. "1 x 70616561 (2 pkgs) - ...", is italic.
      return /^[\u00a0]*[\u2022\u25e6] \d+ x /.test(line)
        ? html.replace(/\(([^)]*)\)/, "(<i>$1</i>)")
        : html;
    })
    .join("<br>");
}

/**
 * Turns each fact from descriptionBullets() into a calendar line - almost
 * always one bullet per fact, EXCEPT "Products: A; B; C", which gets
 * exploded into its own bulleted list (with a group's sub-items nested
 * under it) instead of
 * one bullet with a dozen-plus items crammed onto a single semicolon-joined
 * line. Much easier to actually read on a job with a long parts list.
 *
 * "Charges total: ..." is dropped entirely rather than turned into a
 * bullet - the calendar invite is meant to show workers only their own
 * payout (see buildDescription's Pay section below), not the job's total
 * charge to the customer. This only affects the calendar - job.description
 * itself is untouched, so the Jobs tab still shows the full scraped detail.
 */
function jobDetailLines(description, teamSize = 1) {
  const lines = [];
  for (const item of descriptionBullets(description)) {
    if (/^Charges total:/i.test(item)) continue;
    // "Must commit to attend: ..." is an IKEA-side deadline for the admin,
    // not an instruction for the worker - on the invite it just confused
    // people, so it's left off (it stays in job.description in the app).
    if (/^Must commit to attend:/i.test(item)) continue;
    // Travel info from the source page - the invite is for the address only.
    if (/^Distance to job:/i.test(item)) continue;
    // With more than one worker the job's time is shared, so each person's
    // time is the total divided by the team size.
    const durationMatch = item.match(/^Estimated duration:\s*(\d+)\s*mins?$/i);
    if (durationMatch && teamSize > 1) {
      lines.push(`\u2022 Estimated duration: ${Math.round(Number(durationMatch[1]) / teamSize)} mins each`);
      continue;
    }
    const productsMatch = item.match(/^Products:\s*(.+)$/i);
    if (productsMatch) {
      // Items exactly as the job page lists them: top-level items as "•"
      // bullets, a group's sub-items (marked "> " by the scraper - see
      // SUB_ITEM_MARKER in scraper.js) as indented "◦" bullets under it.
      const products = productsMatch[1]
        .split(";")
        .map((p) => p.trim())
        .filter(Boolean);
      lines.push("Products:");
      const parsed = products.map((p) => ({
        depth: (p.match(/^(?:>\s*)*/)[0].match(/>/g) || []).length,
        text: p.replace(/^(?:>\s*)*/, ""),
      }));
      parsed.forEach((e, i) => {
        if (e.depth > 0) {
          lines.push(`${"\u00a0".repeat(4 * e.depth)}\u25e6 ${e.text}`);
        } else if (parsed[i + 1] && parsed[i + 1].depth > 0) {
          // A group heading (it has sub-items) - bold, like on the job page.
          lines.push(`${BOLD_MARK}\u2022 ${e.text}`);
        } else {
          lines.push(`\u2022 ${e.text}`);
        }
      });
    } else {
      lines.push(`• ${item}`);
    }
  }
  return lines;
}

/**
 * Appends one section to `lines`: a blank-line separator before it (if
 * there's already content above), an optional title, then one bulleted
 * line per item. Skipped entirely if there are no items, so an empty
 * section (e.g. no customer details captured) doesn't leave a stray title
 * or blank line behind.
 */
function pushSection(lines, title, items) {
  if (!items || items.length === 0) return;
  if (lines.length > 0) lines.push("");
  if (title) lines.push(title);
  for (const item of items) lines.push(`• ${item}`);
}

/**
 * Same as pushSection, but for lines that are already fully formatted
 * (e.g. jobDetailLines()'s nested item bullets) - pushed as-is
 * rather than auto-prefixed with "• ".
 */
function pushRawSection(lines, title, rawLines) {
  if (!rawLines || rawLines.length === 0) return;
  if (lines.length > 0) lines.push("");
  if (title) lines.push(title);
  lines.push(...rawLines);
}

/**
 * Builds one calendar event's description: the job's own scraped/typed
 * details (bulleted item list included), a separate Customer section,
 * a Pay section, then the assigned team and source link - each section
 * visually separated by a blank line so it reads as distinct blocks rather
 * than one run-on wall of text.
 *
 * The Pay section deliberately shows ONLY a worker-payout figure - never
 * the IKEA payout, GST, admin cut or profit (those stay admin-only, inside
 * the app's own Jobs tab). `payoutView` controls exactly what that figure
 * is: { mode: "shared", amount } and { mode: "single", amount } both show
 * a plain "Worker payout: $X" line (no "each" suffix on the shared one -
 * every worker on that invite is already being paid that exact amount, so
 * it doesn't need qualifying). No payoutView at all omits the Pay section
 * entirely.
 */
function buildDescription(job, team, payoutView, teamSize = team.length) {
  const lines = [];

  pushRawSection(lines, "Job details", jobDetailLines(job.description, teamSize));

  // Name and phone only - the customer's email is deliberately left out
  // of the calendar invite (workers don't need it, and it's still visible
  // in the app's own Jobs tab for admin use).
  const customerItems = [];
  if (job.customer?.name) customerItems.push(`Name: ${job.customer.name}`);
  if (job.customer?.phone) customerItems.push(`Phone: ${job.customer.phone}`);
  pushSection(lines, "Customer", customerItems);

  const payItems = [];
  if (payoutView?.mode === "shared" || payoutView?.mode === "single") {
    payItems.push(`Worker payout: $${Number(payoutView.amount).toFixed(2)}`);
  }
  pushSection(lines, "Pay for this job", payItems);

  // Link to the page where the team can take / upload photos of the job.
  const origin = getAppOrigin();
  if (job.photoToken && origin) {
    pushRawSection(lines, "Attachments", [`${LINK_MARK}${origin}/photos/${job.photoToken}${LINK_SEP}Take / upload attachments`]);
  }

  // No "Source: <link>" line anymore - that Beehiive URL isn't something a
  // worker needs to see on their calendar invite.
  if (team.length > 0) pushSection(lines, null, [`Assigned team: ${team.map((w) => w.name).join(", ")}`]);

  return formatDescriptionHtml(lines);
}

/**
 * Everything that goes into one assignment event except its guests: title,
 * description, place, times and color. Used both to create an event and to
 * update an existing one in place.
 * @param {object[]} fullTeam - the FULL current team (for the team line, team size and color fallback)
 * @param {string[]} inviteeNames - names shown in the title (whoever this event is for)
 * @param {object} [payoutView] - see buildDescription()
 * @param {Date} [startOverride] - keep this start instead of the job's own / a default one
 */
function eventFields(job, fullTeam, inviteeNames, payoutView, startOverride) {
  const usedDefaultTime = !job.scheduledStart;
  const start = startOverride || (job.scheduledStart ? new Date(job.scheduledStart) : defaultStart());
  const durationMinutes = job.durationMinutes && job.durationMinutes > 0 ? job.durationMinutes : 60;
  // The job's time is shared between everyone on the team (2 workers on a
  // 2 hour job = 1 hour each), so the event is the total divided by the
  // team size.
  const perPersonMinutes = Math.max(1, Math.round(durationMinutes / Math.max(1, fullTeam.length)));
  const end = new Date(start.getTime() + perPersonMinutes * 60000);

  const description = buildDescription(job, fullTeam, payoutView);

  // Colors/times by the job's OWN work area when it's set (see
  // utils/workAreas.js - this is deliberate so a job's color stays the same
  // no matter who ends up assigned). If a job somehow doesn't have its area
  // set (an address that didn't auto-guess, or a hand-created job where it
  // was left blank), fall back to whichever area the assigned team is
  // actually in - since jobs can now only be auto-assigned to workers in
  // the job's own area anyway (see assignment.js's hard work-area filter),
  // this fallback should usually agree with the job's area when it IS set,
  // and guarantees a job never shows up uncolored/default just because its
  // own area field wasn't filled in.
  const effectiveWorkArea = job.workArea || fullTeam.find((w) => w.workArea)?.workArea || null;
  const colorId = effectiveWorkArea ? WORK_AREA_COLOR_IDS[effectiveWorkArea] : undefined;
  // The dateTime below already carries the correct absolute instant (see
  // parseExpectedDate() in scraper.js / JobDraftForm.jsx on the frontend),
  // so this timeZone is mostly about how Google Calendar *displays* it -
  // explicitly the job's own area's zone rather than whatever zone the
  // invitee's Google account happens to default to, so a schedule "shows
  // as" the same real time everyone would expect for that job's location.
  const timeZone = timezoneForWorkArea(effectiveWorkArea);

  // Lead the event title with whoever is actually invited to THIS event
  // (not always the full team - a personal, single-worker event should only
  // show that one worker's name, not the whole team's), keep the scraped
  // "(Job <id>)" tag (see utils/jobTitle.js) next to their name(s), and end
  // with the CUSTOMER's name and phone (never their email - see the
  // Customer section built below, same rule) instead of the job's own
  // scraped description - so a shared calendar reads "Ana + Ben (695676) -
  // John Smith (021 899 987)" at a glance without opening the event -
  // matching the same format the Jobs list uses (see
  // client/src/components/JobCard.jsx). Falls back to the plain title if
  // there's truly nothing to build a useful title from (no job id, no
  // customer name/phone, and somehow none of the invitees have a name).
  const summary = formatAssignedTitle(
    job.title,
    inviteeNames,
    job.customer,
    payoutView?.amount,
    job
  );

  return {
    summary,
    description,
    location: cleanAddress(job.location) || undefined,
    start,
    end,
    timeZone,
    colorId,
    usedDefaultTime,
  };
}

/**
 * Creates ONE calendar event for a job assignment.
 * @param {object} job - needs title, description, location, sourceUrl, scheduledStart, durationMinutes, workArea, sourceUrl
 * @param {object[]} team - the FULL currently-assigned team (each needs name, email, _id) - used for the
 *   "Assigned team" line and the work-area color fallback, regardless of who's actually invited to THIS event
 * @param {object} [options]
 * @param {object[]} [options.attendees] - who actually gets invited to this event; defaults to the whole
 *   `team`. Pass a single-worker array to create a personal, one-attendee event instead.
 * @param {object} [options.payoutView] - what the Pay section shows; see buildDescription(). Omitted entirely
 *   hides the Pay section.
 * @returns {Promise<{created: boolean, eventId?: string, htmlLink?: string, start?: string, end?: string, reason?: string, usedDefaultTime?: boolean}>}
 */
export async function createAssignmentEvent(job, team, options = {}) {
  const fullTeam = (team || []).filter(Boolean);
  const attendees = (options.attendees || fullTeam).filter(Boolean);

  if (!isConfigured()) {
    return {
      created: false,
      reason:
        "Google Calendar is not configured (set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN in server/.env - see README).",
    };
  }

  if (fullTeam.length === 0) {
    return { created: false, reason: "No workers are assigned to this job yet." };
  }

  const invitable = attendees.filter((w) => w.email);
  if (invitable.length === 0) {
    return { created: false, reason: "None of the assigned workers have an email address to invite." };
  }

  const f = eventFields(job, fullTeam, invitable.map((w) => w.name), options.payoutView);

  try {
    const calendar = getClient();
    const { data } = await withRetry(() => (recordCall("insert"), calendar.events.insert({
      calendarId: process.env.GOOGLE_CALENDAR_ID || "primary",
      sendUpdates: "all",
      requestBody: {
        summary: f.summary,
        description: f.description,
        location: f.location,
        start: { dateTime: f.start.toISOString(), timeZone: f.timeZone },
        end: { dateTime: f.end.toISOString(), timeZone: f.timeZone },
        attendees: invitable.map((w) => ({ email: w.email, displayName: w.name })),
        ...(f.colorId ? { colorId: f.colorId } : {}),
      },
    })));

    return {
      created: true,
      eventId: data.id,
      htmlLink: data.htmlLink,
      start: f.start.toISOString(),
      end: f.end.toISOString(),
      usedDefaultTime: f.usedDefaultTime,
    };
  } catch (err) {
    return { created: false, reason: err.message };
  }
}

/**
 * Leaves a red "NOT ACCEPTED" event on the calendar for a worker who
 * declined, so the job doesn't just vanish from it. It has no attendees -
 * nobody is invited or emailed, it only shows on the business calendar - and
 * is marked "free" so it doesn't block that time. Same time, place and
 * details as the invite that was declined.
 * @param {object} job
 * @param {object} worker - the worker who declined
 * @param {number} teamSize - how many people were on the job when they declined (the time is split between them)
 */
export async function createDeclinedEvent(job, worker, teamSize = 1) {
  if (!isConfigured()) return { created: false };

  const start = job.scheduledStart ? new Date(job.scheduledStart) : defaultStart();
  const durationMinutes = job.durationMinutes && job.durationMinutes > 0 ? job.durationMinutes : 60;
  const end = new Date(start.getTime() + Math.max(1, Math.round(durationMinutes / Math.max(1, teamSize))) * 60000);
  const timeZone = timezoneForWorkArea(job.workArea || worker.workArea || null);

  const label = formatAssignedTitle(job.title, [], job.customer, undefined, job);
  const note = `<b>NOT ACCEPTED</b> - ${escapeHtml(worker.name)} declined this job.<br><br>`;

  try {
    const { data } = await withRetry(() => (recordCall("insert"), getClient().events.insert({
      calendarId: process.env.GOOGLE_CALENDAR_ID || "primary",
      sendUpdates: "none",
      requestBody: {
        summary: `NOT ACCEPTED - ${worker.name} - ${label}`,
        description: note + buildDescription(job, [], undefined, teamSize),
        location: cleanAddress(job.location) || undefined,
        start: { dateTime: start.toISOString(), timeZone },
        end: { dateTime: end.toISOString(), timeZone },
        colorId: "11", // Tomato (red)
        transparency: "transparent",
      },
    })));
    return { created: true, eventId: data.id, htmlLink: data.htmlLink };
  } catch (err) {
    console.warn("[googleCalendar] failed to create the not-accepted marker:", err.message);
    return { created: false };
  }
}

/**
 * Deletes a job's "not accepted" markers (see createDeclinedEvent) - called
 * when the job is reassigned or deleted. Pass worker ids to remove only those
 * workers' markers. Updates job.googleCalendar.declined; the caller saves.
 */
export async function deleteDeclinedEvents(job, onlyWorkerIds = null) {
  const keep = [];
  for (const ev of job.googleCalendar?.declined || []) {
    if (onlyWorkerIds && !onlyWorkerIds.includes(String(ev.workerId))) {
      keep.push(ev);
      continue;
    }
    if (ev.eventId) await deleteAssignmentEvent(ev.eventId);
  }
  if (job.googleCalendar) job.googleCalendar.declined = keep;
}

async function getEvent(eventId) {
  try {
    const { data } = await withRetry(
      () => (recordCall("get"), getClient().events.get({ calendarId: process.env.GOOGLE_CALENDAR_ID || "primary", eventId }))
    );
    return data.status === "cancelled" ? null : data;
  } catch (err) {
    // Deleted from the calendar by hand (or never existed) - not an error.
    if ([404, 410].includes(err?.code) || [404, 410].includes(err?.response?.status)) return null;
    throw err;
  }
}

async function patchEvent(eventId, requestBody, sendUpdates) {
  await withRetry(
    () =>
      (recordCall("patch"),
      getClient().events.patch({
        calendarId: process.env.GOOGLE_CALENDAR_ID || "primary",
        eventId,
        sendUpdates,
        requestBody,
      }))
  );
}

/**
 * Brings an EXISTING event's title/description/place/times up to date in
 * place. Guests are NOT re-invited (their responses stay): they're only
 * emailed when the time or place actually changed.
 */
async function updateEventFields(event, job, fullTeam, inviteeNames, payoutView) {
  const keepStart = job.scheduledStart ? undefined : new Date(event.start?.dateTime || Date.now());
  const f = eventFields(job, fullTeam, inviteeNames, payoutView, keepStart);

  const sameInstant = (iso, date) => iso && new Date(iso).getTime() === date.getTime();
  const timeChanged = !sameInstant(event.start?.dateTime, f.start) || !sameInstant(event.end?.dateTime, f.end);
  const placeChanged = (event.location || "") !== (f.location || "");

  const unchanged =
    !timeChanged &&
    !placeChanged &&
    (event.summary || "") === f.summary &&
    (event.description || "") === f.description &&
    (!f.colorId || event.colorId === f.colorId);
  if (unchanged) return;

  await patchEvent(
    event.id,
    {
      summary: f.summary,
      description: f.description,
      location: f.location || "",
      start: { dateTime: f.start.toISOString(), timeZone: f.timeZone },
      end: { dateTime: f.end.toISOString(), timeZone: f.timeZone },
      ...(f.colorId ? { colorId: f.colorId } : {}),
    },
    timeChanged || placeChanged ? "all" : "none"
  );
}

/** Adds/removes guests on an existing event, keeping everyone else's response. */
async function changeAttendees(event, removeEmails, addWorkers, notify) {
  const current = (event.attendees || [])
    .filter((a) => a.email && !removeEmails.has(a.email.toLowerCase()))
    .map((a) => ({ email: a.email, displayName: a.displayName, responseStatus: a.responseStatus }));
  const have = new Set(current.map((a) => a.email.toLowerCase()));
  for (const w of addWorkers) {
    if (!have.has(w.email.toLowerCase())) current.push({ email: w.email, displayName: w.name });
  }
  await patchEvent(event.id, { attendees: current }, notify ? "all" : "none");
}

/**
 * Brings a job's Google Calendar invite(s) in line with its CURRENT team,
 * payouts and details - IN PLACE. Nothing that's already right is re-sent:
 *   - workers who already have an invite keep it (and their Yes/No answer);
 *     it's just updated if the job's details changed
 *   - a newly added worker is invited on their own (added to the shared
 *     event if their payout matches it, otherwise given a personal event)
 *   - a removed worker is taken off (their personal event deleted)
 * Only a time/place change emails the existing guests.
 *
 * Shared vs personal events (see this file's header): workers on the same
 * payout can share one event; a worker on a different payout gets their own,
 * so nobody sees a teammate's pay. A worker with no payout entered yet isn't
 * invited until it is.
 *
 * Mutates job.googleCalendar and saves the job.
 *
 * @param {object} job - a Mongoose Job document (will be saved)
 * @param {object[]} team - the FULL currently-assigned team (populated Worker docs)
 * @param {object} [options]
 * @param {boolean} [options.notifyRemoved=true] - email workers taken off an event
 *   (false for a decline, where they already said no)
 * @returns {Promise<{created: boolean, invited: number, reason?: string, personalized?: boolean, count?: number, htmlLink?: string, usedDefaultTime?: boolean}>}
 *   one summary object suitable for showing directly in the UI. `created` means
 *   the job has at least one calendar event; `invited` is how many workers were
 *   newly invited by this call.
 */
export async function syncAssignmentEvents(job, team, options = {}) {
  const notifyRemoved = options.notifyRemoved !== false;
  const fullTeam = (team || []).filter(Boolean);

  // Every invite carries the job's photo-upload link (saved by persist below).
  if (!job.photoToken) job.photoToken = crypto.randomBytes(18).toString("base64url");

  const live = new Map(
    (job.googleCalendar?.events || [])
      .filter((e) => e.eventId)
      .map((e) => [e.eventId, { eventId: e.eventId, htmlLink: e.htmlLink, workerId: e.workerId || null, amount: e.amount ?? null }])
  );
  const persist = async () => {
    job.googleCalendar.events = [...live.values()];
    await job.save();
  };

  if (fullTeam.length === 0) {
    if (isConfigured()) {
      for (const id of [...live.keys()]) {
        await deleteAssignmentEvent(id, notifyRemoved);
        live.delete(id);
      }
    }
    await persist();
    return { created: false, invited: 0, reason: "No workers are assigned to this job yet." };
  }

  if (!isConfigured()) {
    await persist();
    return {
      created: false,
      invited: 0,
      reason:
        "Google Calendar is not configured (set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN in server/.env - see README).",
    };
  }

  let invited = 0;
  const problems = [];

  try {
    const ready = (w) => payoutFor(job, w) != null;
    const pay = (w) => Number(payoutFor(job, w));
    const emailOf = (w) => (w.email || "").toLowerCase();
    const byEmail = new Map(fullTeam.filter((w) => w.email).map((w) => [emailOf(w), w]));
    const byId = new Map(fullTeam.map((w) => [String(w._id), w]));

    // 1. Read what's on the calendar now.
    let shared = null; // { entry, event }
    const personal = new Map(); // worker id -> { entry, event }
    for (const entry of [...live.values()]) {
      const event = await getEvent(entry.eventId);
      if (!event) {
        live.delete(entry.eventId); // gone from Google - recreated below if still needed
        continue;
      }
      if (entry.workerId) {
        const id = String(entry.workerId);
        if (!byId.has(id)) {
          await deleteAssignmentEvent(entry.eventId, notifyRemoved); // worker left the team
          live.delete(entry.eventId);
        } else if (personal.has(id)) {
          await deleteAssignmentEvent(entry.eventId, false); // stray duplicate
          live.delete(entry.eventId);
        } else {
          personal.set(id, { entry, event });
        }
      } else if (!shared) {
        shared = { entry, event };
      } else {
        await deleteAssignmentEvent(entry.eventId, false); // stray duplicate
        live.delete(entry.eventId);
      }
    }

    // 2. Who is on the shared event, and which payout it stands for.
    const members = [];
    const dropEmails = new Set(); // guests who are no longer on the team
    if (shared) {
      for (const a of shared.event.attendees || []) {
        if (!a.email || a.self || a.organizer) continue;
        const w = byEmail.get(a.email.toLowerCase());
        if (w) members.push(w);
        else dropEmails.add(a.email.toLowerCase());
      }
    }
    let sharedAmount = shared?.entry.amount ?? null;
    let movingOut = []; // members whose payout no longer matches the shared one
    if (shared) {
      const readyMembers = members.filter(ready);
      if (readyMembers.length > 0) {
        const counts = new Map();
        for (const m of readyMembers) counts.set(pay(m), (counts.get(pay(m)) || 0) + 1);
        const best = Math.max(...counts.values());
        const top = [...counts.keys()].filter((p) => counts.get(p) === best);
        sharedAmount = sharedAmount != null && top.includes(Number(sharedAmount)) ? Number(sharedAmount) : top[0];
        movingOut = readyMembers.filter((m) => pay(m) !== sharedAmount);
      }
    }
    const staying = members.filter((m) => !movingOut.includes(m));

    // Nobody left on the shared event - it goes.
    if (shared && staying.length === 0) {
      await deleteAssignmentEvent(shared.entry.eventId, notifyRemoved);
      live.delete(shared.entry.eventId);
      shared = null;
    }

    // 3. Who still needs an invite, and into which event.
    const placeable = fullTeam.filter(
      (w) => w.email && ready(w) && !staying.includes(w) && !personal.has(String(w._id))
    );
    const noEmail = fullTeam.filter((w) => !w.email && !staying.includes(w) && !personal.has(String(w._id)));
    const pending = fullTeam.filter((w) => !ready(w) && !staying.includes(w) && !personal.has(String(w._id)));
    const toAdd = [];
    const toPersonal = [];
    let newShared = [];
    if (shared) {
      for (const w of placeable) (pay(w) === sharedAmount ? toAdd : toPersonal).push(w);
    } else if (personal.size === 0 && placeable.length > 0 && placeable.every((w) => pay(w) === pay(placeable[0]))) {
      newShared = placeable; // first invite for the team: everyone on the same pay shares one event
    } else {
      toPersonal.push(...placeable);
    }

    // 4. Update what exists, in place.
    if (shared) {
      const payoutView = sharedAmount != null ? { mode: "shared", amount: sharedAmount } : undefined;
      await updateEventFields(shared.event, job, fullTeam, [...staying, ...toAdd].map((w) => w.name), payoutView);
      const removeEmails = new Set([...dropEmails, ...movingOut.map(emailOf)]);
      if (removeEmails.size > 0 || toAdd.length > 0) {
        await changeAttendees(shared.event, removeEmails, toAdd, toAdd.length > 0 || notifyRemoved);
        invited += toAdd.length;
      }
      shared.entry.amount = sharedAmount;
    }
    for (const [id, { event }] of personal) {
      const w = byId.get(id);
      const payoutView = ready(w) ? { mode: "single", amount: pay(w) } : undefined;
      await updateEventFields(event, job, fullTeam, [w.name], payoutView);
    }

    // 5. Create what's missing.
    if (newShared.length > 0) {
      const amount = pay(newShared[0]);
      const r = await createAssignmentEvent(job, fullTeam, { attendees: newShared, payoutView: { mode: "shared", amount } });
      if (r.created) {
        live.set(r.eventId, { eventId: r.eventId, htmlLink: r.htmlLink, workerId: null, amount });
        invited += newShared.length;
      } else {
        problems.push(r.reason);
      }
    }
    for (const w of toPersonal) {
      const r = await createAssignmentEvent(job, fullTeam, {
        attendees: [w],
        payoutView: { mode: "single", amount: pay(w) },
      });
      if (r.created) {
        live.set(r.eventId, { eventId: r.eventId, htmlLink: r.htmlLink, workerId: w._id, amount: null });
        invited += 1;
      } else {
        problems.push(`${w.name}: ${r.reason}`);
      }
    }

    await persist();

    const entries = [...live.values()];
    const personalCount = entries.filter((e) => e.workerId).length;
    const notes = [];
    if (entries.length === 0 && pending.length > 0) {
      notes.push("Waiting for a payout to be entered for every assigned worker before sending calendar invites.");
    } else if (pending.length > 0) {
      notes.push(`Waiting for a payout for ${pending.map((w) => w.name).join(", ")} before inviting them`);
    }
    if (noEmail.length > 0) notes.push(`${noEmail.map((w) => w.name).join(", ")}: no email address to invite`);
    if (problems.length > 0) notes.push(`could not be invited: ${problems.join("; ")}`);

    return {
      created: entries.length > 0,
      invited,
      personalized: personalCount > 0 && personalCount === entries.length,
      count: personalCount,
      htmlLink: entries[0]?.htmlLink,
      usedDefaultTime: !job.scheduledStart,
      reason: notes.length > 0 ? notes.join("; ") : undefined,
    };
  } catch (err) {
    await persist();
    return { created: live.size > 0, invited, reason: err.message };
  }
}

/**
 * Cancels a previously created assignment event (e.g. on unassign/delete).
 * Silently does nothing if not configured or there's no event to cancel.
 */
export async function deleteAssignmentEvent(eventId, notifyGuests = true) {
  if (!isConfigured() || !eventId) return { deleted: false };

  try {
    const calendar = getClient();
    await withRetry(() => {
      recordCall("delete");
      return calendar.events.delete({
        calendarId: process.env.GOOGLE_CALENDAR_ID || "primary",
        eventId,
        sendUpdates: notifyGuests ? "all" : "none",
      });
    });
    return { deleted: true };
  } catch (err) {
    console.warn("[googleCalendar] failed to delete event:", err.message);
    return { deleted: false, reason: err.message };
  }
}

// After a quota error the decline check sits out for a while instead of
// piling more calls onto an already-full minute.
let attendeeReadsPausedUntil = 0;

/**
 * Reads back the CURRENT attendee response statuses for many calendar events
 * with ONE list call (a few if the calendar is huge) instead of one call per
 * event - used by services/declineSync.js to notice when an assigned worker
 * has clicked "No" on their invite (Google never pushes that to this app on
 * its own; someone has to go check). Checking event by event used up
 * Google's per-minute quota as soon as there were a few dozen assigned jobs.
 *
 * Looks at events from the last 3 weeks onward. An event that's missing from
 * the result (older, or deleted by hand) simply has no attendees to report.
 * Returns null when nothing could be read (not configured, paused after a
 * quota error, or any other failure) - callers should skip the check then,
 * not treat it as "nobody declined".
 * @param {string[]} eventIds
 * @returns {Promise<Map<string, {email: string, responseStatus: string}[]> | null>}
 *   responseStatus is one of Google's own values: "needsAction",
 *   "declined", "tentative", "accepted".
 */
export async function getAttendeesForEvents(eventIds) {
  if (!isConfigured() || !eventIds?.length) return null;
  if (Date.now() < attendeeReadsPausedUntil) return null;

  const wanted = new Set(eventIds);
  const found = new Map();
  try {
    const calendar = getClient();
    const timeMin = new Date(Date.now() - 21 * 24 * 60 * 60 * 1000).toISOString();
    let pageToken;
    do {
      recordCall("list");
      const { data } = await calendar.events.list({
        calendarId: process.env.GOOGLE_CALENDAR_ID || "primary",
        timeMin,
        maxResults: 2500,
        showDeleted: false,
        singleEvents: false,
        pageToken,
        fields: "nextPageToken,items(id,attendees(email,responseStatus))",
      });
      for (const item of data.items || []) {
        if (!wanted.has(item.id)) continue;
        found.set(
          item.id,
          (item.attendees || []).filter((a) => a.email).map((a) => ({ email: a.email, responseStatus: a.responseStatus }))
        );
      }
      pageToken = data.nextPageToken;
    } while (pageToken);
    return found;
  } catch (err) {
    if (isRateLimitError(err)) {
      attendeeReadsPausedUntil = Date.now() + 2 * 60 * 1000;
      logQuotaHit("the attendee list read", err);
    }
    console.warn("[googleCalendar] failed to read event attendees:", err.message);
    return null;
  }
}

export { isConfigured };
