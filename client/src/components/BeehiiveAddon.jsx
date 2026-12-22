import { useState } from "react";
import { createExtensionKey } from "../api.js";
import { makeZip } from "../utils/zip.js";
import { useToast } from "../toast/ToastContext.jsx";

const FILES = ["background.js", "content.js"];

// Settings card: downloads the Chrome add-on that sends the app's attachments
// to Beehiive from the admin's own logged-in browser.
export default function BeehiiveAddon() {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [downloaded, setDownloaded] = useState(false);

  async function handleDownload() {
    if (
      !window.confirm(
        "This makes a new add-on key. An add-on you downloaded before will stop working until you replace it with this one. Continue?"
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const { key } = await createExtensionKey();
      const origin = window.location.origin;
      const enc = new TextEncoder();
      const get = async (name) => {
        const res = await fetch(`/beehiive-extension/${name}`);
        if (!res.ok) throw new Error(`Could not load ${name}`);
        return res.text();
      };

      const manifest = (await get("manifest.template.json")).replace(/__APP_ORIGIN__/g, origin);
      const files = [
        { name: "manifest.json", data: enc.encode(manifest) },
        { name: "config.json", data: enc.encode(JSON.stringify({ appUrl: origin, key }, null, 2)) },
      ];
      for (const name of FILES) files.push({ name, data: enc.encode(await get(name)) });

      const url = URL.createObjectURL(makeZip(files));
      const a = document.createElement("a");
      a.href = url;
      a.download = "wyelee-beehiive-addon.zip";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setDownloaded(true);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card settings-section">
      <h2>Beehiive add-on (Chrome)</h2>
      <p className="muted small">
        Sends the attachments waiting in the app to their Beehiive jobs in one click, from your own logged-in browser.
      </p>
      <button className="btn btn-primary" onClick={handleDownload} disabled={busy}>
        {busy ? "Preparing..." : "Download add-on"}
      </button>
      {downloaded && (
        <ol className="small">
          <li>Unzip the downloaded file into a folder you will keep.</li>
          <li>In Chrome, open chrome://extensions and turn on Developer mode.</li>
          <li>Click "Load unpacked" and choose that folder.</li>
          <li>
            Open any job on jobs.beehiive.com (logged in) - a blue "Send app attachments to Beehiive" button appears at
            the bottom right.
          </li>
        </ol>
      )}
    </div>
  );
}
