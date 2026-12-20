// Shrinks a photo on the phone before it's uploaded - a modern phone photo
// is 3-6 MB, a 1600px JPEG is a few hundred KB and plenty for a job record.

async function loadBitmap(file) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      // fall through to the <img> route
    }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("unreadable"));
      img.src = url;
    });
  } finally {
    // the image has finished decoding by the time onload fires
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

export function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(new Error("unreadable"));
    reader.readAsDataURL(blob);
  });
}

async function render(bitmap, maxSide, quality) {
  const w = bitmap.width || bitmap.naturalWidth;
  const h = bitmap.height || bitmap.naturalHeight;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  if (!blob) throw new Error("unreadable");
  return toBase64(blob);
}

/** @returns {Promise<{photo: string, thumb: string}>} base64 JPEGs (no data: prefix) */
export async function prepareImage(file) {
  let bitmap;
  try {
    bitmap = await loadBitmap(file);
  } catch {
    throw new Error("This photo could not be read.");
  }
  try {
    const photo = await render(bitmap, 1600, 0.8);
    const thumb = await render(bitmap, 320, 0.7);
    return { photo, thumb };
  } finally {
    bitmap.close?.();
  }
}
