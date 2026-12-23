import { SITE_COOKIE, findSession, readCookie } from "../../utils/session.mjs";
import { AuthError } from "./auth.service.mjs";

// The website's cookie says who is asking; anyone else is refused
export async function signedInUser(req) {
  const session = await findSession(readCookie(req, SITE_COOKIE), "website");
  if (!session?.site_user) throw new AuthError("Please sign in first.", 401);
  return session.site_user;
}
