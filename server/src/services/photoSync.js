import Job from "../models/Job.js";
import JobPhoto from "../models/JobPhoto.js";
import { splitJobTitle } from "../utils/jobTitle.js";
import { openJobUploader, BeehiiveSessionError } from "./beehiiveUpload.js";

// Sends every pending job's photos / PDFs to Beehiive as attachments, one
// file at a time, deleting each from the app once Beehiive has taken it. One
// run at a time; its progress is kept in memory for the page to poll.

let run = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Attachments actually stored, per job (counted from the attachments
// themselves, so it can't drift from the jobs' own counters).
async function storedCounts() {
  const rows = await JobPhoto.aggregate([{ $group: { _id: "$job", n: { $sum: 1 } } }]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

export async function pendingPhotoTotals() {
  const counts = await storedCounts();
  return { jobs: counts.size, files: [...counts.values()].reduce((a, b) => a + b, 0) };
}

/** The jobs that have attachments waiting, for the sync window's list. */
export async function pendingPhotoJobs() {
  const counts = await storedCounts();
  if (counts.size === 0) return [];
  const jobs = await Job.find({ _id: { $in: [...counts.keys()] } })
    .select("title scheduledStart")
    .sort({ scheduledStart: 1, createdAt: 1 })
    .lean();
  return jobs.map((j) => ({ _id: String(j._id), title: j.title, photoCount: counts.get(String(j._id)) }));
}

export function getPhotoSyncRun() {
  return run;
}

const extFor = (type) =>
  type === "application/pdf" ? "pdf" : type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";

export function attachmentFileName(beehiiveJobId, photo, index) {
  if (photo.contentType === "application/pdf" && photo.filename) {
    return photo.filename.replace(/[^\w.\- ()]/g, "_");
  }
  const kind = photo.contentType === "application/pdf" ? "document" : "photo";
  return `${beehiiveJobId}_${kind}_${String(index).padStart(2, "0")}.${extFor(photo.contentType)}`;
}

async function processRun(current) {
  try {
    for (const entry of current.jobs) {
      if (current.error) {
        entry.status = "skipped";
        continue;
      }
      entry.status = "syncing";

      if (!entry.beehiiveId) {
        entry.status = "failed";
        entry.failed = entry.total;
        current.failed += entry.total;
        entry.error = "No Beehiive job ID in this job's title.";
        continue;
      }

      let upload;
      try {
        upload = await openJobUploader(entry.beehiiveId);
      } catch (err) {
        entry.status = "failed";
        entry.failed = entry.total;
        current.failed += entry.total;
        entry.error = err.message;
        if (err instanceof BeehiiveSessionError) current.error = err.message;
        continue;
      }

      const ids = (await JobPhoto.find({ job: entry.id }).select("_id").sort({ createdAt: 1 })).map((p) => p._id);
      let photoNo = 0;
      let docNo = 0;
      for (const id of ids) {
        const photo = await JobPhoto.findById(id).select("-thumb");
        if (!photo) continue;
        const isPdf = photo.contentType === "application/pdf";
        const name = attachmentFileName(entry.beehiiveId, photo, isPdf ? ++docNo : ++photoNo);
        try {
          await upload({ data: photo.data, filename: name, contentType: photo.contentType });
          await photo.deleteOne();
          entry.done++;
          current.done++;
        } catch (err) {
          entry.failed++;
          current.failed++;
          entry.error = err.message;
          if (err instanceof BeehiiveSessionError) {
            current.error = err.message;
            break;
          }
        }
        await sleep(300);
      }

      const left = await JobPhoto.countDocuments({ job: entry.id });
      await Job.updateOne(
        { _id: entry.id },
        { $set: { photoCount: left, ...(left === 0 ? { photosSyncedAt: new Date() } : {}) } }
      );
      entry.status = entry.failed === 0 && left === 0 ? "done" : "failed";
    }
  } catch (err) {
    console.error("[photo-sync]", err);
    current.error = current.error || "Something went wrong while syncing.";
  } finally {
    current.running = false;
    current.finishedAt = new Date();
  }
}

/** @param {string[]} [jobIds] sync just these jobs (database ids); omit for every job with attachments waiting */
export async function startPhotoSync(jobIds) {
  if (run?.running) {
    const err = new Error("A photo sync is already running.");
    err.status = 409;
    throw err;
  }
  const waiting = (await pendingPhotoJobs()).filter((j) => !jobIds || jobIds.includes(j._id));
  const jobs = waiting.map((j) => ({ _id: j._id, title: j.title, photoCount: j.photoCount }));

  run = {
    running: true,
    startedAt: new Date(),
    finishedAt: null,
    error: "",
    total: jobs.reduce((n, j) => n + j.photoCount, 0),
    done: 0,
    failed: 0,
    jobs: jobs.map((j) => ({
      id: String(j._id),
      title: j.title,
      beehiiveId: splitJobTitle(j.title).jobId || "",
      total: j.photoCount,
      done: 0,
      failed: 0,
      status: "waiting",
      error: "",
    })),
  };
  if (jobs.length === 0) {
    run.running = false;
    run.finishedAt = new Date();
    return run;
  }
  processRun(run); // runs in the background; the page polls getPhotoSyncRun()
  return run;
}
