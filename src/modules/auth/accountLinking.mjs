import { prisma } from "../../db/prisma.mjs";
import { deleteSiteUserSessions } from "../../utils/session.mjs";
import { sendQuietly } from "../../utils/sendQuietly.mjs";
import * as templates from "../../utils/emailTemplates.mjs";
import { isValidEmail } from "./auth.validation.mjs";
import { confirmEmail } from "./confirmEmail.mjs";
import { findByEmail } from "./findByEmail.mjs";

// A sign-in problem the visitor should be told about; `code` becomes /login?error=<code>
export class SignInError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// Shared by every "sign in with another service" (Patreon, Google): finds or creates the visitor for an
// identity the service vouches for. `emailVerified` is the SERVICE's word that the address belongs to them.
//   currentUserId   set when someone already signed in is connecting the service to their account
//   unverifiedCode  the error to show when we would have to link by an email the service did not verify
//   source, firstPage   where they first came from and the page they arrived on; kept for a new account only
export async function resolveAccount({ currentUserId = null, email, name, emailVerified, unverifiedCode, source = null, firstPage = null }) {
  let user;
  if (currentUserId) {
    user = await prisma.siteUser.findUnique({ where: { id: currentUserId } });
  } else {
    user = await findByEmail(email);
    // Linking by email is only safe when the service vouches for the address
    if (user && !emailVerified) throw new SignInError(unverifiedCode);
    if (user && !user.email_verified_at) {
      // Whoever registered this address never proved they own it, so what they attached cannot be trusted
      await prisma.siteUser.update({ where: { id: user.id }, data: { password: null, google_id: null } });
      await deleteSiteUserSessions(user.id);
      await prisma.patreonLink.deleteMany({ where: { site_user_id: user.id } });
    }
  }

  if (!user) {
    // The database would count a look-alike as the same address, so its real owner could never sign up
    if (!isValidEmail(email)) throw new Error("Sign-in refused: the address has letters we do not accept");
    const created = await prisma.siteUser.create({
      data: {
        email,
        name: name?.slice(0, 100) || null,
        email_verified_at: emailVerified ? new Date() : null,
        source,
        first_page: firstPage,
      },
    });
    if (emailVerified) sendQuietly(created.email, templates.welcomeEmail(created.name));
    return created;
  }
  if (!user.email_verified_at && emailVerified && user.email === email) {
    return confirmEmail(user.id);
  }
  return user;
}
