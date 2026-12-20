import mongoose from "mongoose";

const { Schema } = mongoose;

// One photo taken on site and sent in through the job's photo link (see
// routes/publicPhotos.js). Always stored against its job - `job` is the
// job's database id and `jobId` its Beehiive id (e.g. "1234567") so it can
// be named/identified without a lookup. Removed when the admin marks the
// job's photos as synced to Beehiive, or when the job is deleted.
const JobPhotoSchema = new Schema(
  {
    job: { type: Schema.Types.ObjectId, ref: "Job", required: true, index: true },
    jobId: { type: String, default: "" },
    data: { type: Buffer, required: true },
    // Empty for a PDF (nothing to preview).
    thumb: { type: Buffer, default: () => Buffer.alloc(0) },
    contentType: { type: String, default: "image/jpeg" },
    // Original file name - only kept for PDFs.
    filename: { type: String, default: "", maxlength: 120 },
    size: { type: Number, default: 0 },
    // Whatever name the person typed on the upload page (optional).
    uploader: { type: String, default: "", trim: true, maxlength: 80 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export default mongoose.model("JobPhoto", JobPhotoSchema);
