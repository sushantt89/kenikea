import { useState, useEffect, useRef } from "react";
import { getPhotoSync, startPhotoSync } from "../api.js";
import { splitJobTitle } from "../utils/jobTitle.js";
import JobPhotos from "./JobPhotos.jsx";

const STATUS_TEXT = {
  waiting: "Waiting",
  syncing: "Sending...",
  done: "Done",
  failed: "Failed",
  skipped: "Not sent",
};

// Sends the photos / PDFs waiting in the app to Beehiive as job attachments,
// showing progress as it goes. `onlyJob` limits it to one job.
export default function BeehiiveSyncModal({ onlyJob, onClose }) {
  const [state, setState] = useState(null); // { pending, run }
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const [showRun, setShowRun] = useState(false);
  // Jobs ticked for this sync (by database id) - every waiting job to begin
  // with; `untouched` keeps new arrivals ticked until the person unticks.
  const [unticked, setUnticked] = useState(() => new Set());
  const [previewId, setPreviewId] = useState(null);
  const timer = useRef(null);

  async function refresh() {
    try {
      setState(await getPhotoSync());
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    refresh();
    return () => clearTimeout(timer.current);
  }, []);

  const running = !!state?.run?.running;
  useEffect(() => {
    if (running) setShowRun(true);
  }, [running]);
  useEffect(() => {
    if (!running) return undefined;
    timer.current = setTimeout(refresh, 1000);
    return () => clearTimeout(timer.current);
  }, [running, state]);

  async function handleStart() {
    setError("");
    setStarting(true);
    try {
      setState(await startPhotoSync(selectedIds));
      setShowRun(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setStarting(false);
    }
  }

  // The server remembers the last run, but its results are only shown if one
  // is running or was started from this window - an old finished run isn't
  // shown again when the window is reopened.
  const run = showRun ? state?.run : null;
  const pending = state?.pending;
  const items = (pending?.items || []).filter((j) => !onlyJob || j._id === onlyJob._id);
  const selected = items.filter((j) => !unticked.has(j._id));
  const selectedIds = selected.map((j) => j._id);
  const selectedFiles = selected.reduce((n, j) => n + j.photoCount, 0);

  function toggle(id) {
    setUnticked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleAll() {
    setUnticked(selected.length === items.length ? new Set(items.map((j) => j._id)) : new Set());
  }
  const handled = run ? run.done + run.failed : 0;
  const percent = run && run.total > 0 ? Math.round((handled / run.total) * 100) : 0;
  const finished = run && !run.running;
  const nothingToDo = state && !running && items.length === 0;

  return (
    <div className="form-modal-backdrop" onClick={running ? undefined : onClose}>
      <div className="card form-modal-panel beehiive-sync" onClick={(e) => e.stopPropagation()}>
        <button className="form-modal-close" onClick={onClose} aria-label="Close">
          ×
        </button>
        <h2>Sync attachments to Beehiive</h2>
        {onlyJob && <p className="muted small">{onlyJob.title}</p>}

        {error && <div className="form-error">{error}</div>}
        {!state && !error && <p className="muted">Loading...</p>}

        {state && !running && items.length > 0 && (
          <>
            {!onlyJob && (
              <label className="beehiive-sync-all">
                <input type="checkbox" checked={selected.length === items.length} onChange={toggleAll} /> Select all (
                {selected.length} of {items.length} jobs selected)
              </label>
            )}
            <ul className="beehiive-sync-list">
              {items.map((j) => (
                <li key={j._id} className="beehiive-sync-pick">
                  <div className="beehiive-sync-pick-row">
                    <label>
                      <input type="checkbox" checked={!unticked.has(j._id)} onChange={() => toggle(j._id)} />{" "}
                      <strong>{splitJobTitle(j.title).jobId || j.title}</strong>
                      <span className="muted small">
                        {" "}
                        {j.photoCount} file{j.photoCount === 1 ? "" : "s"}
                      </span>
                    </label>
                    {!onlyJob && (
                      <button className="btn btn-small" onClick={() => setPreviewId(previewId === j._id ? null : j._id)}>
                        {previewId === j._id ? "Hide" : "Preview"}
                      </button>
                    )}
                  </div>
                  {previewId === j._id && <JobPhotos job={j} compact onChange={refresh} />}
                </li>
              ))}
            </ul>
          </>
        )}
        {nothingToDo && !finished && <p className="muted">Nothing waiting to sync.</p>}

        {run && run.total > 0 && (
          <>
            <div className="beehiive-sync-bar">
              <div style={{ width: `${percent}%` }} />
            </div>
            <p className="small">
              {handled} of {run.total} sent{run.failed > 0 ? ` (${run.failed} failed)` : ""}
              {running ? "..." : ""}
            </p>
            <ul className="beehiive-sync-list">
              {run.jobs.map((j) => (
                <li key={j.id} className={`beehiive-sync-${j.status}`}>
                  <div>
                    <strong>{splitJobTitle(j.title).jobId || j.title}</strong>
                    <span className="muted small">
                      {" "}
                      {j.done}/{j.total}
                    </span>
                    {j.error && <div className="small beehiive-sync-error">{j.error}</div>}
                  </div>
                  <span className="small">{STATUS_TEXT[j.status] || j.status}</span>
                </li>
              ))}
            </ul>
          </>
        )}

        {run?.error && <div className="form-error">{run.error}</div>}
        {finished && run.total > 0 && !run.error && run.failed === 0 && (
          <p className="beehiive-sync-ok">All sent and marked as synced.</p>
        )}

        <div className="job-actions">
          {!running && items.length > 0 && (
            <button className="btn btn-primary" onClick={handleStart} disabled={starting || selected.length === 0}>
              {selected.length === 0
                ? "Select a job"
                : `Sync ${selected.length} job${selected.length === 1 ? "" : "s"} (${selectedFiles} file${selectedFiles === 1 ? "" : "s"})`}
            </button>
          )}
          <button className="btn" onClick={onClose} disabled={running}>
            {running ? "Sending..." : "Close"}
          </button>
        </div>
      </div>
    </div>
  );
}
