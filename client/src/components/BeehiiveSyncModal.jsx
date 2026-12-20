import { useState, useEffect, useRef } from "react";
import { getPhotoSync, startPhotoSync } from "../api.js";
import { splitJobTitle } from "../utils/jobTitle.js";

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
    if (!running) return undefined;
    timer.current = setTimeout(refresh, 1000);
    return () => clearTimeout(timer.current);
  }, [running, state]);

  async function handleStart() {
    setError("");
    setStarting(true);
    try {
      setState(await startPhotoSync(onlyJob?._id));
    } catch (err) {
      setError(err.message);
    } finally {
      setStarting(false);
    }
  }

  const run = state?.run;
  const pending = state?.pending;
  const handled = run ? run.done + run.failed : 0;
  const percent = run && run.total > 0 ? Math.round((handled / run.total) * 100) : 0;
  const finished = run && !run.running;
  const nothingToDo = state && !running && (!pending || pending.files === 0);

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

        {state && !running && pending && pending.files > 0 && (
          <p>
            {pending.files} file{pending.files === 1 ? "" : "s"} waiting in {pending.jobs} job
            {pending.jobs === 1 ? "" : "s"}.
          </p>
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
          {!running && pending && pending.files > 0 && (
            <button className="btn btn-primary" onClick={handleStart} disabled={starting}>
              {finished && run.failed > 0 ? "Try again" : "Start sync"}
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
