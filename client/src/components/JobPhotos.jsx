import { useState, useEffect } from "react";
import { getJobPhotos, fetchJobPhotoBlob, deleteJobPhoto, markJobPhotosSynced } from "../api.js";
import { makeZip } from "../utils/zip.js";
import { splitJobTitle } from "../utils/jobTitle.js";
import { useToast } from "../toast/ToastContext.jsx";

// On-site photos for one job: sent from the link in its calendar invite,
// stored against the job, viewed/downloaded here, then cleared once they've
// been copied to Beehiive.
export default function JobPhotos({ job, onChange }) {
  const { showToast } = useToast();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState(null); // { id, url }

  const { jobId } = splitJobTitle(job.title);
  const label = jobId || String(job._id).slice(-6);
  const count = data ? data.photos.length : job.photoCount || 0;

  async function load() {
    try {
      setData(await getJobPhotos(job._id));
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  useEffect(() => {
    if (open) load();
  }, [open, job._id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => viewing && URL.revokeObjectURL(viewing.url), [viewing]);

  async function handleView(photo) {
    try {
      const blob = await fetchJobPhotoBlob(job._id, photo.id);
      setViewing({ id: photo.id, url: URL.createObjectURL(blob) });
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function handleDelete(photoId) {
    if (!window.confirm("Delete this photo?")) return;
    try {
      await deleteJobPhoto(job._id, photoId);
      setViewing(null);
      await load();
      onChange?.();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function handleDownloadAll() {
    setBusy(true);
    try {
      const files = [];
      for (let i = 0; i < data.photos.length; i++) {
        const p = data.photos[i];
        const blob = await fetchJobPhotoBlob(job._id, p.id);
        const ext = p.contentType === "image/png" ? "png" : p.contentType === "image/webp" ? "webp" : "jpg";
        files.push({
          name: `${label}_photo_${String(i + 1).padStart(2, "0")}.${ext}`,
          data: new Uint8Array(await blob.arrayBuffer()),
        });
      }
      const url = URL.createObjectURL(makeZip(files));
      const a = document.createElement("a");
      a.href = url;
      a.download = `job-${label}-photos.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleSynced() {
    if (!window.confirm(`Mark job ${label}'s photos as synced to Beehiive? This deletes all ${count} photo(s) from the app.`)) return;
    setBusy(true);
    try {
      await markJobPhotosSynced(job._id);
      await load();
      onChange?.();
      showToast("Photos cleared", "success");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyLink() {
    const url = `${window.location.origin}/photos/${data.token}`;
    try {
      await navigator.clipboard.writeText(url);
      showToast("Photo link copied", "success");
    } catch {
      window.prompt("Photo link", url);
    }
  }

  return (
    <div className="job-photos">
      <button className="btn btn-small" onClick={() => setOpen((o) => !o)}>
        {open ? "Hide photos" : `Photos${count ? ` (${count})` : ""}`}
      </button>

      {open && (
        <div className="job-photos-body">
          {!data ? (
            <span className="muted small">Loading...</span>
          ) : (
            <>
              {data.photos.length === 0 ? (
                <p className="muted small">
                  {data.syncedAt ? "All photos synced." : "No photos yet."}
                </p>
              ) : (
                <div className="job-photos-grid">
                  {data.photos.map((p) => (
                    <button key={p.id} className="job-photo-thumb" onClick={() => handleView(p)} title={p.uploader || ""}>
                      <img src={p.thumb} alt="Job photo" />
                    </button>
                  ))}
                </div>
              )}
              <div className="job-actions">
                {data.photos.length > 0 && (
                  <>
                    <button className="btn btn-small btn-primary" onClick={handleDownloadAll} disabled={busy}>
                      Download all
                    </button>
                    <button className="btn btn-small" onClick={handleSynced} disabled={busy}>
                      Mark as synced
                    </button>
                  </>
                )}
                <button className="btn btn-small" onClick={handleCopyLink}>
                  Copy photo link
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {viewing && (
        <div className="form-modal-backdrop" onClick={() => setViewing(null)}>
          <div className="job-photo-viewer" onClick={(e) => e.stopPropagation()}>
            <img src={viewing.url} alt="Job photo" />
            <div className="job-actions">
              <button className="btn btn-small btn-danger" onClick={() => handleDelete(viewing.id)}>
                Delete
              </button>
              <button className="btn btn-small" onClick={() => setViewing(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
