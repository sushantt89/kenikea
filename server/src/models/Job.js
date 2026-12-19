import mongoose from "mongoose";
import { WORK_AREAS } from "../utils/workAreas.js";

const { Schema } = mongoose;

const JobSchema = new Schema(
  {
    title: {
      type: String,
      required: [true, "Title is required"],
      trim: true,
    },
    description: {
      type: String,
      default: "",
    },
    // Blank for a manually-created job (see client's Home.jsx "+ Create a
    // job manually" button) - only a job scraped from a real link has one.
    sourceUrl: {
      type: String,
      default: "",
      trim: true,
    },
    location: {
      type: String,
      default: "",
      trim: true,
    },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
    // Which of the business's work areas this job is in - auto-guessed from
    // the address (see services/scraper.js + utils/workAreas.js) but
    // editable by hand. Drives the Google Calendar event color for this
    // job (see services/googleCalendar.js) - deliberately the JOB's area,
    // not whichever worker(s) end up assigned.
    workArea: {
      type: String,
      enum: [...WORK_AREAS, null],
      default: null,
    },
    // Easy (under 1hr), Medium (1-3hrs), Difficult (over 3hrs) - doubles as
    // "required skill level" for the assignment engine (see
    // services/assignment.js, which maps a worker's 1-5 skillLevel onto
    // this same three-tier scale to score the match).
    difficulty: {
      type: String,
      enum: ["Easy", "Medium", "Difficult"],
      default: "Medium",
    },
    priority: {
      type: String,
      enum: ["Low", "Medium", "High"],
      default: "Medium",
    },
    status: {
      type: String,
      enum: ["Unassigned", "Assigned", "Completed"],
      default: "Unassigned",
    },
    // A job can need more than one worker (see requiredWorkerCount() in
    // services/assignment.js - a job over 3 hours needs 2, one with an IKEA
    // payout over $500 needs 3). Each entry's `payout` is what that
    // specific worker is being paid for this job, entered by hand (it's
    // not automatically calculated - see the `pay` block below for the
    // one figure that IS calculated, which is the business/admin's cut).
    assignedWorkers: [
      {
        worker: { type: Schema.Types.ObjectId, ref: "Worker" },
        payout: { type: Number, default: null },
      },
    ],
    assignedAt: {
      type: Date,
      default: null,
    },
    // When the job should happen, and how long it's expected to take.
    // Used to build the Google Calendar event on assignment.
    scheduledStart: {
      type: Date,
      default: null,
    },
    durationMinutes: {
      type: Number,
      default: 60,
    },
    // True when the job includes packaging removal - "PACKAGING REMOVAL"
    // is added to the end of its title (job list and calendar invite).
    packagingRemoval: {
      type: Boolean,
      default: false,
    },
    // Same idea for the other two extras - "SKIRTING / CORNICE CUT" and
    // "HOLE CUT" are added to the end of the title when ticked.
    skirtingCut: {
      type: Boolean,
      default: false,
    },
    holeCut: {
      type: Boolean,
      default: false,
    },
    // Customer details, when the source job includes them (e.g. a
    // homeowner requesting an assembly/repair). Purely informational.
    customer: {
      name: { type: String, default: "" },
      phone: { type: String, default: "" },
      email: { type: String, default: "" },
    },
    // The IKEA payout to the business for this job, in whatever currency
    // the job's OWN work area uses - AUD for every Australian area, NZD
    // for Auckland (see utils/workAreas.js's currencyForWorkArea(), which
    // every reader of this field should use rather than assuming AUD).
    // Scraped when available (see scraper.js) or entered by hand. Drives
    // the `pay` breakdown below; see services/pay.js for the formula.
    chargesTotal: { type: Number, default: null },
    // Snapshot of the ADMIN'S pay calculation at the rates that applied
    // when it was last computed (on save) - i.e. what the business itself
    // receives from the IKEA payout after GST and its share, NOT what any
    // individual worker is paid (that's assignedWorkers[].payout above,
    // entered by hand per worker). Snapshotted so a later change to the
    // business's GST rate or share doesn't silently rewrite the numbers on
    // jobs that already went out with a calendar invite. See
    // services/pay.js for the formula.
    pay: {
      gstRate: { type: Number, default: null },
      gstAmount: { type: Number, default: null },
      afterGst: { type: Number, default: null },
      adminShare: { type: Number, default: null },
      adminPay: { type: Number, default: null },
    },
    // Populated after Google Calendar event(s) are created for the
    // assignment, so they can be looked up/cancelled later. A job can end
    // up with MORE THAN ONE event: when every assigned worker is being
    // paid the same amount, one shared event invites the whole team; when
    // payouts differ, each worker gets their OWN personal event instead so
    // nobody can see a teammate's pay in a shared invite description (see
    // services/googleCalendar.js's syncAssignmentEvents). `workerId` is
    // null on a shared event's entry, or set to that one worker's id on a
    // personal event. No events exist at all until every assigned worker
    // has a payout entered.
    googleCalendar: {
      events: {
        type: [
          {
            eventId: { type: String },
            htmlLink: { type: String },
            workerId: { type: Schema.Types.ObjectId, ref: "Worker", default: null },
            // For the shared event only: the payout it stands for.
            amount: { type: Number, default: null },
          },
        ],
        default: [],
      },
      // Red "NOT ACCEPTED" markers left on the calendar when a worker
      // declines (see services/declineSync.js). Kept apart from `events`
      // because those get rebuilt on every team/payout change; these stay as
      // a record until someone is assigned to the job again, or it is deleted.
      declined: {
        type: [
          {
            eventId: { type: String },
            htmlLink: { type: String },
            workerId: { type: Schema.Types.ObjectId, ref: "Worker", default: null },
          },
        ],
        default: [],
      },
    },
    // Set when the scraper produced a best-guess field so the UI can
    // flag it for the user to double check before saving.
    extraction: {
      confidence: { type: String, enum: ["high", "medium", "low"], default: "low" },
      notes: { type: String, default: "" },
    },
    // Hides a job from the normal Jobs list once it's stale, without ever
    // deleting it - see routes/jobs.js's archiveStaleJobs(), which sweeps
    // every job older than 6 months (by scheduledStart, or createdAt when
    // it has none) into here automatically on every Jobs list load. Also
    // settable by hand at any age via the "Archive"/"Unarchive" button on
    // each job's card (client/src/components/JobCard.jsx) - the Jobs page
    // has a filter to view archived jobs on their own (see Jobs.jsx),
    // otherwise they're excluded from every other view.
    archived: { type: Boolean, default: false },
    archivedAt: { type: Date, default: null },
    // On-site photos (see models/JobPhoto.js, routes/publicPhotos.js). The
    // token is the secret in the job's "Take / upload photos" link that goes
    // into its calendar invite; photoCount is kept in step with the photos
    // stored, and photosSyncedAt is when the admin last cleared them after
    // copying them to Beehiive.
    photoToken: { type: String, default: undefined },
    photoCount: { type: Number, default: 0 },
    photosSyncedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// The Jobs list filters/sorts/pages in the database (see routes/jobs.js).
JobSchema.index({ archived: 1, createdAt: -1 });
JobSchema.index({ scheduledStart: 1 });
JobSchema.index({ "assignedWorkers.worker": 1 });
JobSchema.index({ status: 1 });
JobSchema.index({ photoToken: 1 }, { unique: true, sparse: true });

export default mongoose.model("Job", JobSchema);
