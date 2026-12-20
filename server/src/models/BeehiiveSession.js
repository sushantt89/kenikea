import mongoose from "mongoose";

// The saved Beehiive login (see services/beehiiveSession.js). Kept in the
// database rather than a file on the server because the host (Render) wipes
// the server's disk on every deploy/restart, which logged the app out of
// Beehiive each time. A single document.
const BeehiiveSessionSchema = new mongoose.Schema(
  {
    _id: { type: String, default: "main" },
    savedAt: { type: Number, required: true },
    cookies: { type: [mongoose.Schema.Types.Mixed], default: [] },
  },
  { minimize: false }
);

export default mongoose.model("BeehiiveSession", BeehiiveSessionSchema);
