import { useState, useEffect, useRef } from "react";
import { useParams } from "react-router-dom";
import { getPublicPhotoInfo, uploadPublicPhoto } from "../api.js";
import { prepareImage, toBase64 } from "../utils/imageResize.js";

const isPdf = (file) => file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");

const NAME_KEY = "photoUploaderName";

function readName() {
  try {
    return localStorage.getItem(NAME_KEY) || "";
  } catch {
    return "";
  }
}

// Public page opened from the link in a job's calendar invite: the team takes
// or picks photos, can remove any they don't want, then sends them all at
// once - they're stored against that job.
export default function PhotoUpload() {
  const { token } = useParams();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [name, setName] = useState(readName);
  // Photos chosen but not sent yet: { id, file, preview, status: "ready" | "sending" | "error", error }
  const [items, setItems] = useState([]);
  const [sent, setSent] = useState(0);
  const [sending, setSending] = useState(false);
  const nextId = useRef(1);
  const itemsRef = useRef([]);
  itemsRef.current = items;

  useEffect(() => {
    getPublicPhotoInfo(token)
      .then(setInfo)
      .catch((err) => setError(err.message));
  }, [token]);

  useEffect(
    () => () => itemsRef.current.forEach((it) => it.preview && URL.revokeObjectURL(it.preview)),
    []
  );

  function setItem(id, patch) {
    setItems((list) => list.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  }

  function handleFiles(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;
    const added = files.map((file) => ({
      id: nextId.current++,
      file,
      preview: isPdf(file) ? "" : URL.createObjectURL(file),
      pdf: isPdf(file),
      status: "ready",
      error: "",
    }));
    setItems((list) => [...list, ...added]);
  }

  function handleRemove(item) {
    if (item.preview) URL.revokeObjectURL(item.preview);
    setItems((list) => list.filter((it) => it.id !== item.id));
  }

  async function handleSend() {
    const queue = itemsRef.current.filter((it) => it.status !== "sending");
    if (queue.length === 0) return;
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch {
      // not important
    }
    setSending(true);
    for (const it of queue) {
      setItem(it.id, { status: "sending", error: "" });
      try {
        if (isPdf(it.file)) {
          if (it.file.size > 8 * 1024 * 1024) throw new Error("This PDF is too large (8 MB max).");
          await uploadPublicPhoto(token, {
            photo: await toBase64(it.file),
            filename: it.file.name || "document.pdf",
            name: name.trim(),
          });
        } else {
          const { photo, thumb } = await prepareImage(it.file);
          await uploadPublicPhoto(token, { photo, thumb, name: name.trim() });
        }
        if (it.preview) URL.revokeObjectURL(it.preview);
        setItems((list) => list.filter((x) => x.id !== it.id));
        setSent((n) => n + 1);
      } catch (err) {
        setItem(it.id, { status: "error", error: err.message });
      }
    }
    setSending(false);
  }

  const failed = items.filter((i) => i.status === "error").length;

  return (
    <div className="login-page">
      <div className="card login-card photo-upload">
        <img src="/wyelee-logo.png" alt="WyeLee" className="login-logo" />
        <h1>Job photos &amp; PDFs</h1>

        {error ? (
          <div className="form-error">{error}</div>
        ) : !info ? (
          <span className="muted">Loading...</span>
        ) : (
          <>
            {info.jobId && <span className="muted small login-subtitle">Job {info.jobId}</span>}

            <label className="photo-upload-name">
              Your name (optional)
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </label>

            <label className="btn photo-upload-btn">
              Take photo
              <input type="file" accept="image/*" capture="environment" onChange={handleFiles} hidden />
            </label>
            <label className="btn photo-upload-btn">
              Choose from gallery
              <input type="file" accept="image/*" multiple onChange={handleFiles} hidden />
            </label>
            <label className="btn photo-upload-btn">
              Add PDF
              <input type="file" accept="application/pdf,.pdf" multiple onChange={handleFiles} hidden />
            </label>

            {items.length > 0 && (
              <>
                <div className="photo-upload-grid">
                  {items.map((it) => (
                    <div key={it.id} className={`photo-upload-tile photo-upload-${it.status}`}>
                      {it.pdf ? (
                        <div className="photo-upload-pdf">
                          <strong>PDF</strong>
                          <span>{it.file.name}</span>
                        </div>
                      ) : (
                        <img src={it.preview} alt="Selected photo" />
                      )}
                      {it.status === "sending" ? (
                        <span className="photo-upload-badge">Sending...</span>
                      ) : (
                        <button
                          type="button"
                          className="photo-upload-remove"
                          onClick={() => handleRemove(it)}
                          disabled={sending}
                          aria-label="Remove photo"
                        >
                          ×
                        </button>
                      )}
                      {it.status === "error" && <span className="photo-upload-badge photo-upload-badge-error">Failed</span>}
                    </div>
                  ))}
                </div>
                {failed > 0 && !sending && (
                  <p className="form-error">{failed} file{failed === 1 ? "" : "s"} failed to send - tap Send to try again.</p>
                )}
                <button className="btn btn-primary photo-upload-btn" onClick={handleSend} disabled={sending}>
                  {sending ? "Sending..." : `Send ${items.length} file${items.length === 1 ? "" : "s"}`}
                </button>
              </>
            )}

            {sent > 0 && !sending && items.length === 0 && (
              <p className="photo-upload-done">
                {sent} file{sent === 1 ? "" : "s"} sent. You can add more.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
