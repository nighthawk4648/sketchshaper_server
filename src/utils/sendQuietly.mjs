import { sendMail } from "./mailer.mjs";

// A mail failure must never change the answer (that would reveal which emails exist), but it must be loud in the logs
export const sendQuietly = (to, template) =>
  sendMail({ to, ...template }).catch((err) =>
    console.error(`Could not send "${template.subject}" to ${to}:`, err.message),
  );
