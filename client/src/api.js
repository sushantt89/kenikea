const BASE = "/api";

// The logged-in user's session token (see AuthContext.jsx), kept as a
// module-level variable so every api.js call can attach it without every
// caller having to pass it through by hand. AuthContext calls
// setAuthToken() whenever login/logout happens; this line just means a
// page refresh doesn't momentarily forget it before AuthContext mounts.
let authToken = null;
try {
  authToken = localStorage.getItem("authToken");
} catch {
  // localStorage can throw in some contexts (private browsing, disabled
  // storage) - just start logged out rather than crashing the app.
}

export function setAuthToken(token) {
  authToken = token;
  try {
    if (token) localStorage.setItem("authToken", token);
    else localStorage.removeItem("authToken");
  } catch {
    // best-effort only - see above
  }
}

async function request(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;

  const res = await fetch(`${BASE}${path}`, { ...options, headers });

  const isJson = res.headers.get("content-type")?.includes("application/json");
  const body = isJson ? await res.json() : null;

  if (!res.ok) {
    // Only treat a 401 as "your session in THIS app expired" when it's
    // actually one of the two messages requireAuth (server/src/middleware/
    // auth.js) sends. Every other error - including a Beehiive-login-link
    // or Beehiive-session problem from the /scrape endpoint - must NOT log
    // the user out of the whole app just because it happens to reuse status
    // 401 for its own, unrelated reason. (Server-side, those Beehiive cases
    // now use 409 instead of 401 for exactly this reason - this check is a
    // second, independent safety net in case anything else ever reuses 401.)
    const isAppSessionExpired =
      res.status === 401 &&
      (body?.error === "Please log in to continue." ||
        body?.error === "Your account no longer exists - please log in again.");
    if (isAppSessionExpired) {
      // Session expired/invalid - let AuthContext know so it can clear
      // itself and send the user back to the login page, from wherever in
      // the app this happened to fire.
      window.dispatchEvent(new Event("auth:unauthorized"));
    }
    const message = body?.error || `Request failed (${res.status})`;
    throw new Error(message);
  }

  return body;
}

// Auth
export const login = (email, password) =>
  request("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
export const forgotPassword = (email) =>
  request("/auth/forgot-password", { method: "POST", body: JSON.stringify({ email }) });
export const resetPassword = (data) =>
  request("/auth/reset-password", { method: "POST", body: JSON.stringify(data) });
export const getMe = () => request("/auth/me");
export const getUsers = () => request("/auth/users");
export const createUser = (data) => request("/auth/users", { method: "POST", body: JSON.stringify(data) });
export const deleteUser = (id) => request(`/auth/users/${id}`, { method: "DELETE" });

// Push notifications
export const getPushPublicKey = () => request("/push/public-key");
export const subscribePush = (subscription) =>
  request("/push/subscribe", { method: "POST", body: JSON.stringify({ subscription }) });
export const unsubscribePush = (endpoint) =>
  request("/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint }) });
export const sendTestPush = () => request("/push/test", { method: "POST" });

// Workers
export const getWorkers = () => request("/workers");
export const getWorker = (id) => request(`/workers/${id}`);
export const createWorker = (data) => request("/workers", { method: "POST", body: JSON.stringify(data) });
export const updateWorker = (id, data) =>
  request(`/workers/${id}`, { method: "PUT", body: JSON.stringify(data) });
export const deleteWorker = (id) => request(`/workers/${id}`, { method: "DELETE" });
export const updateWorkerAvailability = (id, entries) =>
  request(`/workers/${id}/availability`, { method: "PUT", body: JSON.stringify({ entries }) });
export const syncWorkerAvailability = () => request("/workers/sync-availability", { method: "POST" });
export const getRolloutStatus = () => request("/workers/rollout-status");
export const updateRolloutFormUrl = (formUrl) =>
  request("/workers/rollout-status", { method: "PUT", body: JSON.stringify({ formUrl }) });
export const rollOutForm = () => request("/workers/roll-out", { method: "POST" });

// Jobs
export const getJobs = () => request("/jobs");

// Query string from a plain object, skipping empty values.
function qs(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  const str = q.toString();
  return str ? `?${str}` : "";
}

// One filtered page of jobs: { items, total, page, pageSize, pageCount, hasAnyJobs }.
export const getJobsPage = (params) => request(`/jobs${qs(params)}`);
// Every job matching the filters (for the Excel export): { items, total }.
export const getJobsAll = (params) => request(`/jobs${qs({ ...params, all: 1 })}`);
// Just the fields the overview totals need, for every matching job.
export const getJobsOverview = (params) => request(`/jobs/overview${qs(params)}`);
// One page of workers: { items, total, page, pageSize, pageCount }.
export const getWorkersPage = (params) => request(`/workers${qs(params)}`);
// [{ _id, name, workArea }] for dropdowns.
export const getWorkerOptions = () => request("/workers/options");
export const getJob = (id) => request(`/jobs/${id}`);
export const scrapeJobLink = (url) =>
  request("/jobs/scrape", { method: "POST", body: JSON.stringify({ url }) });
export const createJob = (data) => request("/jobs", { method: "POST", body: JSON.stringify(data) });
export const updateJob = (id, data) => request(`/jobs/${id}`, { method: "PUT", body: JSON.stringify(data) });
export const deleteJob = (id) => request(`/jobs/${id}`, { method: "DELETE" });
export const getCandidates = (id) => request(`/jobs/${id}/candidates`);
export const assignJob = (id) => request(`/jobs/${id}/assign`, { method: "POST" });
export const assignJobTo = (id, workerId) =>
  request(`/jobs/${id}/assign-to/${workerId}`, { method: "PUT" });
export const setWorkerPayout = (id, workerId, payout) =>
  request(`/jobs/${id}/payout/${workerId}`, { method: "PUT", body: JSON.stringify({ payout }) });
export const unassignWorkerFromJob = (id, workerId) =>
  request(`/jobs/${id}/unassign-worker/${workerId}`, { method: "POST" });
export const resendCalendarInvites = (id) => request(`/jobs/${id}/resend-invites`, { method: "POST" });

// On-site photos (see components/JobPhotos.jsx and pages/PhotoUpload.jsx)
export const getJobPhotos = (id) => request(`/jobs/${id}/photos`);
export const deleteJobPhoto = (id, photoId) => request(`/jobs/${id}/photos/${photoId}`, { method: "DELETE" });
export const markJobPhotosSynced = (id) => request(`/jobs/${id}/photos/synced`, { method: "POST" });
export const createExtensionKey = () => request("/extension-key", { method: "POST" });
export const getPhotoSync = () => request("/jobs/photos/sync");
export const startPhotoSync = (jobIds) =>
  request("/jobs/photos/sync", { method: "POST", body: JSON.stringify(jobIds ? { jobIds } : {}) });
export const uploadJobAttachment = (id, data) =>
  request(`/jobs/${id}/photos`, { method: "POST", body: JSON.stringify(data) });
export async function fetchJobPhotoBlob(id, photoId) {
  const res = await fetch(`${BASE}/jobs/${id}/photos/${photoId}`, {
    headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
  });
  if (!res.ok) throw new Error("Could not load the photo.");
  return res.blob();
}
// Public (no login) - used by the page behind the calendar invite's link.
export const getPublicPhotoInfo = (token) => request(`/public/photos/${encodeURIComponent(token)}`);
export const uploadPublicPhoto = (token, data) =>
  request(`/public/photos/${encodeURIComponent(token)}`, { method: "POST", body: JSON.stringify(data) });
export const unassignJob = (id) => request(`/jobs/${id}/unassign`, { method: "POST" });
export const completeJob = (id) => request(`/jobs/${id}/complete`, { method: "POST" });
export const archiveJob = (id) => request(`/jobs/${id}/archive`, { method: "POST" });
export const unarchiveJob = (id) => request(`/jobs/${id}/unarchive`, { method: "POST" });

// Notifications (the bell icon in the navbar - see components/NotificationBell.jsx)
export const getNotifications = () => request("/notifications");
export const markNotificationRead = (id) => request(`/notifications/${id}/read`, { method: "PUT" });
export const markAllNotificationsRead = () => request("/notifications/read-all", { method: "PUT" });
