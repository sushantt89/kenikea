import express, { Router } from "express";
import Job from "../models/Job.js";
import { storeAttachment, AttachmentError } from "../services/attachments.js";
import { splitJobTitle } from "../utils/jobTitle.js";

// Public (no login) - the link in a job's calendar invite opens a page that
// uses these two endpoints. The long random token in the link is the only
// "key", and it only ever allows adding photos to that one job.
const router = Router();

// Photos arrive as base64 inside JSON (already shrunk on the phone).
router.use(express.json({ limit: "12mb" }));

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

// POST /api/public/photos/:token - body: { photo: base64, thumb?: base64, name?, filename? }
router.post("/:token", async (req, res, next) => {
  try {
    const job = await findJob(req.params.token);
    if (!job) return res.status(404).json({ error: "This upload link is not valid any more." });
    const count = await storeAttachment(job, req.body);
    res.status(201).json({ ok: true, count });
  } catch (err) {
    if (err instanceof AttachmentError) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

export default router;
