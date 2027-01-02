import { prisma } from "../../db/prisma.mjs";
import { config } from "../../config/config.mjs";
import { syncMarketing } from "../../utils/brevoContacts.mjs";

const DAY = 24 * 60 * 60 * 1000;
const RESEND_DAYS = 7;

// An opt-out made while Brevo was down would be lost, so recent ones are sent again. Never opt-ins: someone may
// have unsubscribed inside Brevo. `where` narrows it, so a test can send only its own rows
export async function resendOptOuts(where) {
  if (!config.brevo_api_key || !config.brevo_list_id) return;
  const optedOut = {
    ...where,
    email_verified_at: { not: null },
    marketing_opt_in: false,
    marketing_asked_at: { gt: new Date(Date.now() - RESEND_DAYS * DAY) },
  };
  try {
    const rows = await prisma.siteUser.findMany({ where: optedOut, select: { id: true }, orderBy: { id: "asc" } });
    for (const { id } of rows) {
      // Read again just before sending: they may have agreed since the list was made
      const user = await prisma.siteUser.findFirst({ where: { ...optedOut, id }, select: { email: true } });
      if (!user) continue;
      await syncMarketing({ email: user.email, optIn: false });
      // They agreed while it was being sent, so it may have undone that
      const agreed = await prisma.siteUser.findFirst({ where: { id, marketing_opt_in: true }, select: { email: true, name: true } });
      if (agreed) await syncMarketing({ ...agreed, optIn: true });
    }
  } catch (error) {
    console.error("[opt-out-resend]", error.message);
  }
}

export function startOptOutResend() {
  setTimeout(resendOptOuts, 5000).unref();
  setInterval(resendOptOuts, DAY).unref();
}
