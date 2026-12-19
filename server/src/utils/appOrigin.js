import { isSingleServiceDeployment } from "./deployment.js";

// The public address of this app (e.g. https://app.wyeleeassembly.com.au),
// used for links written into calendar invites. CLIENT_ORIGIN / APP_URL win
// when set; otherwise it's learned from the address the logged-in admin is
// using (see rememberOrigin), then Render's own URL as a last resort.
let remembered = "";

export function rememberOrigin(req, res, next) {
  if (isSingleServiceDeployment && req.get("host")) {
    remembered = `${req.protocol}://${req.get("host")}`;
  }
  next();
}

export function getAppOrigin() {
  const env = process.env.CLIENT_ORIGIN || process.env.APP_URL || "";
  const origin = env || remembered || process.env.RENDER_EXTERNAL_URL || "";
  return origin.replace(/\/+$/, "");
}
