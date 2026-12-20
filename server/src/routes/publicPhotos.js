import express, { Router } from "express";
import Job from "../models/Job.js";
import JobPhoto from "../models/JobPhoto.js";
import { splitJobTitle } from "../utils/jobTitle.js";

// Public (no login) - the link in a job's calendar invite opens a page that
// uses these two endpoints. The long random token in the link is the only
// "key", and it only ever allows adding photos to that one job.
const router = Router();

const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const MAX_PDF_BYTES = 8 * 1024 * 1024;
const MAX_THUMB_BYTES = 250 * 1024;
const MAX_PHOTOS_PER_JOB = 80;

// Photos arrive as base64 inside JSON (already shrunk on the phone).
router.use(express.json({ limit: "12mb" }));

function imageType(buf) {
  if (buf.length > 5 && buf.toString("latin1", 0, 5) === "%PDF-") return "application/pdf";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 8 && buf[0] === 0x89 && buf.toString("latin1", 1, 4) === "PNG") return "image/png";
  if (buf.length > 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

async function findJob(token) {
  if (typeof token !== "string" || token.length < 16 || token.length > 64) return null;
  return Job.findOne({ photoToken: token }).select("title photoCount photosSyncedAt");
}

// GET /api/public/photos/:token - what the upload page shows.
router.get("/:token", async (req, res, next) => {
  try {
    const job = await findJob(req.params.token);
    if (!job) return res.status(404).json({ error: "This upload link is not valid any more." });
    const { jobId } = splitJobTitle(job.title);
    res.json({ jobId: jobId || "", count: job.photoCount || 0 });
  } catch (err) {
    next(err);
  }
});

// POST /api/public/photos/:token - body: { photo: base64, thumb: base64, name? }
router.post("/:token", async (req, res, next) => {
  try {
    const job = await findJob(req.params.token);
    if (!job) return res.status(404).json({ error: "This upload link is not valid any more." });

    const { photo, thumb, name, filename } = req.body || {};
    if (typeof photo !== "string") {
      return res.status(400).json({ error: "No file received." });
    }
    const data = Buffer.from(photo, "base64");
    const contentType = imageType(data);
    const isPdf = contentType === "application/pdf";
    // A PDF has no preview image; every photo needs a JPEG one.
    const thumbData = !isPdf && typeof thumb === "string" ? Buffer.from(thumb, "base64") : Buffer.alloc(0);
    if (!contentType || (!isPdf && imageType(thumbData) !== "image/jpeg")) {
      return res.status(400).json({ error: "That file is not supported (photos or PDFs only)." });
    }
    if (data.length > (isPdf ? MAX_PDF_BYTES : MAX_PHOTO_BYTES) || thumbData.length > MAX_THUMB_BYTES) {
      return res.status(413).json({ error: "That file is too large." });
    }

    const existing = await JobPhoto.countDocuments({ job: job._id });
    if (existing >= MAX_PHOTOS_PER_JOB) {
      return res.status(409).json({ error: `This job already has ${MAX_PHOTOS_PER_JOB} attachments.` });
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

    // New photos mean there's something to sync again.
    job.photoCount = existing + 1;
    job.photosSyncedAt = null;
    await job.save();

    res.status(201).json({ ok: true, count: job.photoCount });
  } catch (err) {
    next(err);
  }
});

export default router;
