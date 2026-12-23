// Writes the verification, welcome and team emails to email-preview/ so they can be opened in a browser.
//   npm run email:preview
//   npm run email:preview -- --send someone@example.com   (sends real "[TEST]" copies through Brevo)
import fs from "fs";
import path from "path";
import { config } from "../config/config.mjs";
import { sendMail } from "../utils/mailer.mjs";
import * as templates from "../utils/emailTemplates.mjs";

const emails = {
  verify: templates.verifyEmail("preview-token-0123456789"),
  welcome: templates.welcomeEmail("Alex"),
  "team-added": templates.teamAdded({ ownerName: "Alex Smith", hasAccount: false }),
  "team-removed": templates.teamRemoved(),
};

const dir = path.resolve("email-preview");
fs.mkdirSync(dir, { recursive: true });
for (const [name, mail] of Object.entries(emails)) {
  for (const [ext, body] of [["html", mail.html], ["txt", mail.text]]) {
    const file = path.join(dir, `${name}.${ext}`);
    fs.writeFileSync(file, body);
    console.log(file);
  }
}

const at = process.argv.indexOf("--send");
if (at !== -1) {
  const to = process.argv[at + 1];
  if (!to || to.startsWith("--")) {
    console.error("Usage: npm run email:preview -- --send someone@example.com");
    process.exit(1);
  }
  if (!config.brevo_api_key) {
    console.error("BREVO_API_KEY is not set, so no test email can be sent.");
    process.exit(1);
  }
  for (const mail of Object.values(emails)) {
    await sendMail({ to, ...mail, subject: `[TEST] ${mail.subject}` }).catch((err) => {
      console.error(`Could not send "${mail.subject}":`, err.response?.data?.message || err.message);
      process.exit(1);
    });
    console.log(`Sent "[TEST] ${mail.subject}" to ${to}`);
  }
}
