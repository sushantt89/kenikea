import mongoose from "mongoose";

// The key the Chrome add-on uses to read the waiting attachments (see
// routes/extension.js). Only a hash is stored; one key at a time.
const ExtensionKeySchema = new mongoose.Schema(
  {
    _id: { type: String, default: "main" },
    hash: { type: String, required: true },
  },
  { timestamps: true }
);

export default mongoose.model("ExtensionKey", ExtensionKeySchema);
