// A scraped job's title has its IKEA "Job <id>" number baked directly into
// the string - either as a "<title> (Job <id>)" suffix, or as the whole
// title ("Job <id>") when no better title text was found (see
// server/src/services/scraper.js's draftFromBeehiiveHtml). There's no
// separate jobId field, so this pulls it back out of the title whenever a
// display needs it - used to show "WorkerA + WorkerB (12345) - Customer
// Name" in the Jobs list as a job's title (see JobCard.jsx). Kept in sync
// by hand with the server's equivalent, server/src/utils/jobTitle.js,
// which does the same thing for the Google Calendar event title -
// client/server don't share code in this repo, so this logic is
// intentionally duplicated rather than imported.
//
// The job's own scraped/typed title text (e.g. "PAX wardrobe assembly",
// "Assembly Rectification") is deliberately NOT part of that display
// title anymore - it rarely helps tell one job apart from another at a
// glance, whereas who's working it and which customer it's for does. The
// raw title text itself is untouched on job.title (still shown/edited via
// JobDraftForm's "Title" field, still searchable) - only the DISPLAY
// string built by formatAssignedTitle() below drops it.
const JOB_ID_SUFFIX = /\s*\(Job\s+(\d+)\)\s*$/i;
const JOB_ID_ONLY = /^Job\s+(\d+)$/i;

/**
 * Splits a job's title into its embedded IKEA job id (if any) and the rest
 * of the title with that id removed. A manually-created job (no scraped
 * id, see JobDraftForm.jsx's "+ Create a job manually") or any title that
 * doesn't match either pattern just comes back with an empty jobId and the
 * title unchanged.
 */
export function splitJobTitle(title) {
  const raw = title || "";

  const suffixMatch = raw.match(JOB_ID_SUFFIX);
  if (suffixMatch) {
    return { jobId: suffixMatch[1], cleanTitle: raw.slice(0, suffixMatch.index).trim() };
  }

  const onlyMatch = raw.match(JOB_ID_ONLY);
  if (onlyMatch) {
    return { jobId: onlyMatch[1], cleanTitle: "" };
  }

  return { jobId: "", cleanTitle: raw };
}

// " - PACKAGING REMOVAL - SKIRTING / CORNICE CUT - HOLE CUT" for whichever of
// the job's extras are ticked. `flags` is the job itself (or any object with
// packagingRemoval / skirtingCut / holeCut); a plain `true` still means
// packaging removal, for older callers.
function extrasSuffix(flags) {
  const f = flags === true ? { packagingRemoval: true } : flags || {};
  const parts = [];
  if (f.packagingRemoval) parts.push("PACKAGING REMOVAL");
  if (f.skirtingCut) parts.push("SKIRTING / CORNICE CUT");
  if (f.holeCut) parts.push("HOLE CUT");
  return parts.map((p) => ` - ${p}`).join("");
}

/**
 * "WorkerA + WorkerB (12345) - Customer Name (Customer Phone)" - the
 * display title used for a job everywhere its title is shown.
 * Leads with whoever's actually assigned, falling back to "Unassigned"
 * when there's nobody yet; keeps the IKEA "(Job <id>)" tag pulled out of
 * the stored title; and ends with the CUSTOMER's name and phone number
 * (never their email - that stays admin-only) when on file, since for
 * this business who's doing a job, which customer it's for, and how to
 * reach them identify it far better than its own generic scraped
 * description ever did.
 * Falls back to the plain stored title only when there's truly nothing to
 * build a useful display from - no job id, no customer name/phone, nobody
 * assigned - e.g. a bare manually-created job with no customer entered
 * yet.
 * @param {object} [customer] - job.customer ({name, phone, email}) -
 *   only name and phone are ever used here.
 * @param {object} [flags] - the job (or {packagingRemoval, skirtingCut, holeCut}): each ticked
 *   extra adds its label to the end, e.g. " - PACKAGING REMOVAL - HOLE CUT".
 */
export function formatAssignedTitle(title, workerNames, customer, flags = null) {
  const names = (workerNames || []).filter(Boolean);
  const { jobId } = splitJobTitle(title);
  const customerName = (customer?.name || "").trim();
  const customerPhone = (customer?.phone || "").trim();
  const customerPart = customerName
    ? customerPhone
      ? `${customerName} (${customerPhone})`
      : customerName
    : customerPhone;

  const suffix = extrasSuffix(flags);
  if (!jobId && !customerPart && names.length === 0) return `${title || ""}${suffix}`;

  const who = names.length > 0 ? names.join(" + ") : "Unassigned";
  const idPart = jobId ? ` (${jobId})` : "";
  const lead = `${who}${idPart}`;
  return `${customerPart ? `${lead} - ${customerPart}` : lead}${suffix}`;
}
