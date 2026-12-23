import crypto from "crypto";
import express, { Router } from "express";
import Job from "../models/Job.js";
import JobPhoto from "../models/JobPhoto.js";
import ExtensionKey from "../models/ExtensionKey.js";
import { splitJobTitle } from "../utils/jobTitle.js";
import { storeAttachment, AttachmentError } from "../services/attachments.js";
import { attachmentFileName } from "../services/photoSync.js";
import { isObjectId } from "../services/jobQuery.js";

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

// ---- For the logged-in admin (Settings page): make the add-on's key.
export const extensionKeyRouter = Router();

// POST /api/extension-key - creates a new key (replacing any old one) and
// returns it ONCE; only its hash is kept.
extensionKeyRouter.post("/", async (req, res, next) => {
  try {
    const key = `wl_${crypto.randomBytes(24).toString("base64url")}`;
    await ExtensionKey.findByIdAndUpdate("main", { hash: sha256(key) }, { upsert: true, new: true });
    res.json({ key });
  } catch (err) {
    next(err);
  }
});

// ---- For the Chrome add-on: read the waiting attachments, mark them done.
const router = Router();

async function requireExtensionKey(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const key = header.startsWith("Bearer ") ? header.slice(7) : "";
    const stored = await ExtensionKey.findById("main").lean();
    const a = Buffer.from(sha256(key));
    const b = Buffer.from(stored?.hash || "");
    if (!key || !stored || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ error: "The add-on's key is not valid - download the add-on again from Settings." });
    }
    next();
  } catch (err) {
    next(err);
  }
}
router.use(requireExtensionKey);

// GET /api/ext/pending - jobs with attachments waiting
router.get("/pending", async (req, res, next) => {
  try {
    const photos = await JobPhoto.find({}).select("job contentType filename size createdAt").sort({ createdAt: 1 }).lean();
    const byJob = new Map();
    for (const p of photos) {
      const k = String(p.job);
      if (!byJob.has(k)) byJob.set(k, []);
      byJob.get(k).push(p);
    }
    if (byJob.size === 0) return res.json({ jobs: [] });

    const jobs = await Job.find({ _id: { $in: [...byJob.keys()] } })
      .select("title scheduledStart")
      .sort({ scheduledStart: 1, createdAt: 1 })
      .lean();

    res.json({
      jobs: jobs.map((j) => {
        const beehiiveId = splitJobTitle(j.title).jobId || "";
        let photoNo = 0;
        let docNo = 0;
        return {
          id: String(j._id),
          beehiiveId,
          title: j.title,
          files: byJob.get(String(j._id)).map((p) => {
            const isPdf = p.contentType === "application/pdf";
            return {
              id: String(p._id),
              name: attachmentFileName(beehiiveId, p, isPdf ? ++docNo : ++photoNo),
              contentType: p.contentType,
              size: p.size,
            };
          }),
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/ext/files/:id - the file itself
router.get("/files/:id", async (req, res, next) => {
  try {
    if (!isObjectId(req.params.id)) return res.status(404).json({ error: "Not found" });
    const photo = await JobPhoto.findById(req.params.id).select("data contentType");
    if (!photo) return res.status(404).json({ error: "Not found" });
    res.set("Content-Type", photo.contentType);
    res.send(photo.data);
  } catch (err) {
    next(err);
  }
});

// GET /api/ext/files/:id/thumb - small preview image (none for a PDF)
router.get("/files/:id/thumb", async (req, res, next) => {
  try {
    if (!isObjectId(req.params.id)) return res.status(404).json({ error: "Not found" });
    const photo = await JobPhoto.findById(req.params.id).select("thumb");
    if (!photo) return res.status(404).json({ error: "Not found" });
    if (!photo.thumb?.length) return res.status(204).end();
    res.set("Content-Type", "image/jpeg");
    res.send(photo.thumb);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/ext/files/:id - the admin removes an attachment by hand
router.delete("/files/:id", async (req, res, next) => {
  try {
    if (!isObjectId(req.params.id)) return res.status(404).json({ error: "Not found" });
    const photo = await JobPhoto.findById(req.params.id).select("job");
    if (!photo) return res.json({ ok: true });
    await photo.deleteOne();
    const left = await JobPhoto.countDocuments({ job: photo.job });
    await Job.updateOne({ _id: photo.job }, { $set: { photoCount: left } });
    res.json({ ok: true, left });
  } catch (err) {
    next(err);
  }
});

// POST /api/ext/jobs/:id/files - the admin adds an attachment by hand
// body: { photo: base64, thumb?: base64, filename? }
router.post("/jobs/:id/files", express.json({ limit: "12mb" }), async (req, res, next) => {
  try {
    if (!isObjectId(req.params.id)) return res.status(404).json({ error: "Job not found" });
    const job = await Job.findById(req.params.id).select("title photoCount photosSyncedAt");
    if (!job) return res.status(404).json({ error: "Job not found" });
    const count = await storeAttachment(job, { ...req.body, name: "Add-on" });
    res.status(201).json({ ok: true, count });
  } catch (err) {
    if (err instanceof AttachmentError) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// DELETE /api/ext/jobs/:id/files - drop all of a job's waiting attachments
// (the job itself stays), so it leaves the sync list
router.delete("/jobs/:id/files", async (req, res, next) => {
  try {
    if (!isObjectId(req.params.id)) return res.status(404).json({ error: "Job not found" });
    const result = await JobPhoto.deleteMany({ job: req.params.id });
    await Job.updateOne({ _id: req.params.id }, { $set: { photoCount: 0 } });
    res.json({ ok: true, removed: result.deletedCount });
  } catch (err) {
    next(err);
  }
});

// POST /api/ext/files/:id/done - Beehiive has it: remove it from the app
router.post("/files/:id/done", async (req, res, next) => {
  try {
    if (!isObjectId(req.params.id)) return res.status(404).json({ error: "Not found" });
    const photo = await JobPhoto.findById(req.params.id).select("job");
    if (!photo) return res.json({ ok: true }); // already gone
    await photo.deleteOne();
    const left = await JobPhoto.countDocuments({ job: photo.job });
    await Job.updateOne(
      { _id: photo.job },
      { $set: { photoCount: left, ...(left === 0 ? { photosSyncedAt: new Date() } : {}) } }
    );
    res.json({ ok: true, left });
  } catch (err) {
    next(err);
  }
});

export default router;
