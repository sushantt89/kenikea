import JobPhoto from "../models/JobPhoto.js";
import { splitJobTitle } from "../utils/jobTitle.js";

// Saving one on-site photo / PDF against a job - shared by the public upload
// link (routes/publicPhotos.js) and the admin's own "Add" button
// (routes/jobs.js).

const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const MAX_PDF_BYTES = 8 * 1024 * 1024;
const MAX_THUMB_BYTES = 250 * 1024;
export const MAX_ATTACHMENTS_PER_JOB = 80;

function fileType(buf) {
  if (buf.length > 5 && buf.toString("latin1", 0, 5) === "%PDF-") return "application/pdf";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 8 && buf[0] === 0x89 && buf.toString("latin1", 1, 4) === "PNG") return "image/png";
  if (buf.length > 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

export class AttachmentError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {import("mongoose").Document} job - needs title, photoCount, photosSyncedAt
 * @param {{photo: string, thumb?: string, name?: string, filename?: string}} body - base64 file (+ JPEG preview for images)
 * @returns {Promise<number>} the job's new attachment count
 */
export async function storeAttachment(job, body) {
  const { photo, thumb, name, filename } = body || {};
  if (typeof photo !== "string") throw new AttachmentError(400, "No file received.");

  const data = Buffer.from(photo, "base64");
  const contentType = fileType(data);
  const isPdf = contentType === "application/pdf";
  // A PDF has no preview image; every photo needs a JPEG one.
  const thumbData = !isPdf && typeof thumb === "string" ? Buffer.from(thumb, "base64") : Buffer.alloc(0);
  if (!contentType || (!isPdf && fileType(thumbData) !== "image/jpeg")) {
    throw new AttachmentError(400, "That file is not supported (photos or PDFs only).");
  }
  if (data.length > (isPdf ? MAX_PDF_BYTES : MAX_PHOTO_BYTES) || thumbData.length > MAX_THUMB_BYTES) {
    throw new AttachmentError(413, "That file is too large.");
  }

  const existing = await JobPhoto.countDocuments({ job: job._id });
  if (existing >= MAX_ATTACHMENTS_PER_JOB) {
    throw new AttachmentError(409, `This job already has ${MAX_ATTACHMENTS_PER_JOB} attachments.`);
  }

  const { jobId } = splitJobTitle(job.title);
  await JobPhoto.create({
    job: job._id,
    jobId: jobId || "",
    data,
    thumb: thumbData,
    contentType,
    size: data.length,
    filename: isPdf && typeof filename === "string" ? filename.slice(0, 120) : "",
    uploader: typeof name === "string" ? name.slice(0, 80) : "",
  });

  // New files mean there's something to sync again.
  job.photoCount = existing + 1;
  job.photosSyncedAt = null;
  await job.save();
  return job.photoCount;
}
