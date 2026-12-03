import { prisma } from "../../db/prisma.mjs";
import { sendQuietly } from "../../utils/sendQuietly.mjs";
import * as templates from "../../utils/emailTemplates.mjs";

// Marks the address confirmed and returns the user. The welcome email goes out only the first time:
// the update only matches an unconfirmed row, so two parallel confirmations send one welcome.
export async function confirmEmail(userId) {
  const { count } = await prisma.siteUser.updateMany({
    where: { id: userId, email_verified_at: null },
    data: { email_verified_at: new Date() },
  });
  const user = await prisma.siteUser.findUnique({ where: { id: userId } });
  if (count) sendQuietly(user.email, templates.welcomeEmail(user.name)); // not awaited: must not slow the request
  return user;
}
