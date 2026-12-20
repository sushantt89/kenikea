import { useState, useEffect } from "react";
import { getJobPhotos, fetchJobPhotoBlob, deleteJobPhoto, markJobPhotosSynced, uploadJobAttachment } from "../api.js";
import { prepareImage, toBase64 } from "../utils/imageResize.js";
import { makeZip } from "../utils/zip.js";
import { splitJobTitle } from "../utils/jobTitle.js";
import { useToast } from "../toast/ToastContext.jsx";
import BeehiiveSyncModal from "./BeehiiveSyncModal.jsx";

// On-site photos for one job: sent from the link in its calendar invite,
// stored against the job, viewed/downloaded here, then cleared once they've
// been copied to Beehiive.
// `compact` is the bare list (thumbnails, remove, add) used inside the sync
// window: always open, without the send / synced / link buttons.
export default function JobPhotos({ job, onChange, compact = false }) {
  const { showToast } = useToast();
  const [open, setOpen] = useState(compact);
  const [adding, setAdding] = useState(false);
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState(null); // { id, url }
  const [syncing, setSyncing] = useState(false);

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
      // A PDF opens in its own tab (the window is opened first so the
      // browser doesn't block it as a pop-up).
      const tab = photo.contentType === "application/pdf" ? window.open("", "_blank") : null;
      const blob = await fetchJobPhotoBlob(job._id, photo.id);
      const url = URL.createObjectURL(blob);
      if (photo.contentType === "application/pdf") {
        if (tab) tab.location.href = url;
        else showToast("Allow pop-ups to open PDFs", "error");
        return;
      }
      setViewing({ id: photo.id, url });
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function handleDelete(photoId) {
    if (!window.confirm("Delete this attachment?")) return;
    try {
      await deleteJobPhoto(job._id, photoId);
      setViewing(null);
      await load();
      onChange?.();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function handleAdd(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;
    setAdding(true);
    let failed = 0;
    let lastError = "";
    for (const file of files) {
      try {
        const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
        if (isPdf) {
          await uploadJobAttachment(job._id, { photo: await toBase64(file), filename: file.name || "document.pdf" });
        } else {
          const { photo, thumb } = await prepareImage(file);
          await uploadJobAttachment(job._id, { photo, thumb });
        }
      } catch (err) {
        failed++;
        lastError = err.message;
      }
    }
    setAdding(false);
    if (failed > 0) showToast(`${failed} file${failed === 1 ? "" : "s"} could not be added: ${lastError}`, "error");
    await load();
    onChange?.();
  }

  async function handleDownloadAll() {
    setBusy(true);
    try {
      const files = [];
      let photoNo = 0;
      let docNo = 0;
      for (let i = 0; i < data.photos.length; i++) {
        const p = data.photos[i];
        const blob = await fetchJobPhotoBlob(job._id, p.id);
        const pdf = p.contentType === "application/pdf";
        const ext = pdf ? "pdf" : p.contentType === "image/png" ? "png" : p.contentType === "image/webp" ? "webp" : "jpg";
        const n = String(pdf ? ++docNo : ++photoNo).padStart(2, "0");
        files.push({
          name: `${label}_${pdf ? "document" : "photo"}_${n}.${ext}`,
          data: new Uint8Array(await blob.arrayBuffer()),
        });
      }
      const url = URL.createObjectURL(makeZip(files));
      const a = document.createElement("a");
      a.href = url;
      a.download = `job-${label}-attachments.zip`;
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
    if (!window.confirm(`Mark job ${label}'s attachments as synced to Beehiive? This deletes all ${count} attachment(s) from the app.`)) return;
    setBusy(true);
    try {
      await markJobPhotosSynced(job._id);
      await load();
      onChange?.();
      showToast("Attachments cleared", "success");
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
      showToast("Upload link copied", "success");
    } catch {
      window.prompt("Upload link", url);
    }
  }

  return (
    <div className="job-photos">
      {!compact && (
        <button className="btn btn-small" onClick={() => setOpen((o) => !o)}>
          {open ? "Hide attachments" : `Attachments${count ? ` (${count})` : ""}`}
        </button>
      )}

      {open && (
        <div className="job-photos-body">
          {!data ? (
            <span className="muted small">Loading...</span>
          ) : (
            <>
              {data.photos.length === 0 ? (
                <p className="muted small">
                  {data.syncedAt ? "All attachments synced." : "No attachments yet."}
                </p>
              ) : (
                <div className="job-photos-grid">
                  {data.photos.map((p) => (
                    <button key={p.id} className="job-photo-thumb" onClick={() => handleView(p)} title={p.uploader || ""}>
                      {p.thumb ? (
                        <img src={p.thumb} alt="Job photo" />
                      ) : (
                        <div className="photo-upload-pdf">
                          <strong>PDF</strong>
                          <span>{p.filename}</span>
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              )}
              <div className="job-actions">
                <label className="btn btn-small" aria-disabled={adding}>
                  {adding ? "Adding..." : "Add"}
                  <input type="file" accept="image/*,application/pdf,.pdf" multiple onChange={handleAdd} disabled={adding} hidden />
                </label>
                {!compact && data.photos.length > 0 && (
                  <>
                    <button className="btn btn-small btn-primary" onClick={handleDownloadAll} disabled={busy}>
                      Download all
                    </button>
                    <button className="btn btn-small btn-primary" onClick={() => setSyncing(true)} disabled={busy}>
                      Send to Beehiive
                    </button>
                    <button className="btn btn-small" onClick={handleSynced} disabled={busy}>
                      Mark as synced
                    </button>
                  </>
                )}
                {!compact && (
                  <button className="btn btn-small" onClick={handleCopyLink}>
                    Copy upload link
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {syncing && (
        <BeehiiveSyncModal
          onlyJob={job}
          onClose={() => {
            setSyncing(false);
            load();
            onChange?.();
          }}
        />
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
