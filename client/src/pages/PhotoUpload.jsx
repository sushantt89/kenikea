import { useState, useEffect, useRef } from "react";
import { useParams } from "react-router-dom";
import { getPublicPhotoInfo, uploadPublicPhoto } from "../api.js";
import { prepareImage } from "../utils/imageResize.js";

const NAME_KEY = "photoUploaderName";

function readName() {
  try {
    return localStorage.getItem(NAME_KEY) || "";
  } catch {
    return "";
  }
}

// Public page opened from the link in a job's calendar invite: the team takes
// or picks photos and they're stored against that job.
export default function PhotoUpload() {
  const { token } = useParams();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [name, setName] = useState(readName);
  const [items, setItems] = useState([]);
  const nextId = useRef(1);

  useEffect(() => {
    getPublicPhotoInfo(token)
      .then(setInfo)
      .catch((err) => setError(err.message));
  }, [token]);

  function setItem(id, patch) {
    setItems((list) => list.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  }

  async function handleFiles(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch {
      // not important
    }
    const added = files.map((file) => ({ id: nextId.current++, file, status: "waiting", error: "" }));
    setItems((list) => [...list, ...added]);

    for (const it of added) {
      setItem(it.id, { status: "uploading" });
      try {
        const { photo, thumb } = await prepareImage(it.file);
        await uploadPublicPhoto(token, { photo, thumb, name: name.trim() });
        setItem(it.id, { status: "done" });
      } catch (err) {
        setItem(it.id, { status: "error", error: err.message });
      }
    }
  }

  const done = items.filter((i) => i.status === "done").length;
  const busy = items.some((i) => i.status === "waiting" || i.status === "uploading");

  return (
    <div className="login-page">
      <div className="card login-card photo-upload">
        <img src="/wyelee-logo.png" alt="WyeLee" className="login-logo" />
        <h1>Job photos</h1>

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

            <label className="btn btn-primary photo-upload-btn">
              Take photo
              <input type="file" accept="image/*" capture="environment" onChange={handleFiles} hidden />
            </label>
            <label className="btn photo-upload-btn">
              Choose from gallery
              <input type="file" accept="image/*" multiple onChange={handleFiles} hidden />
            </label>

            {items.length > 0 && (
              <>
                <p className="muted small">
                  {busy ? "Uploading..." : `${done} photo${done === 1 ? "" : "s"} sent`}
                </p>
                <ul className="photo-upload-list">
                  {items.map((it) => (
                    <li key={it.id}>
                      <span className="photo-upload-file">{it.file.name || "Photo"}</span>
                      <span className={`photo-upload-status photo-upload-${it.status}`}>
                        {it.status === "done" ? "Sent" : it.status === "error" ? it.error : "Sending..."}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
