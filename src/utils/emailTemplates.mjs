import { config } from "../config/config.mjs";

const site = () => (config.frontend_url || "https://www.sketchshaper.com").replace(/\/+$/, "");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const wrap = (title, lines, link) => ({
  text: `${lines.join("\n\n")}${link ? `\n\n${link}` : ""}\n\n— Sketch shaper`,
  html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;color:#111">
<h2 style="margin:0 0 16px">${esc(title)}</h2>
${lines.map((l) => `<p style="line-height:1.5">${esc(l)}</p>`).join("")}
${link ? `<p><a href="${esc(link)}" style="display:inline-block;background:#16a34a;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none">Open link</a></p><p style="font-size:12px;color:#555;word-break:break-all">${esc(link)}</p>` : ""}
<p style="color:#555;font-size:13px">— Sketch shaper</p></div>`,
});

const FONT = "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

// Professional layout for the verification and welcome emails: table-based with inline styles so it holds up in
// every mail client. The small <style> block only adds the mobile padding and dark mode, which clients may ignore.
const brandedEmail = ({ subject, preheader, heading, paragraphs = [], items = [], button, note, footerReason }) => {
  const host = site().replace(/^https?:\/\//, "");
  const year = new Date().getFullYear();
  const pad = "&#847;&zwnj;&nbsp;".repeat(30);
  const p = (t) => `<p class="em-text" style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#1f2937">${esc(t)}</p>`;
  const itemRows = items.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 24px">${items
        .map(
          (i) => `<tr><td width="28" valign="top" style="padding:6px 0;font-size:16px;line-height:1.6;color:#16a34a;font-weight:700">&#10003;</td><td class="em-text" style="padding:6px 0;font-size:16px;line-height:1.6;color:#1f2937"><a href="${esc(i.url)}" style="color:#16a34a;text-decoration:none;font-weight:600">${esc(i.text)}</a></td></tr>`,
        )
        .join("")}</table>`
    : "";
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<title>${esc(subject)}</title>
<style>
@media (max-width:600px){.em-body{padding:24px !important}}
@media (prefers-color-scheme: dark){.em-bg{background:#030712 !important}.em-card{background:#111827 !important}.em-text{color:#e5e7eb !important}.em-h{color:#f9fafb !important}.em-muted{color:#9ca3af !important}}
</style>
</head>
<body class="em-bg" style="margin:0;padding:0;background:#f4f5f7;font-family:${FONT}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}${pad}</div>
<table role="presentation" class="em-bg" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#f4f5f7">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" class="em-card" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;font-family:${FONT};font-size:16px;line-height:1.6;color:#1f2937">
<tr><td align="center" style="background:#070B14;padding:28px"><img src="${site()}/email/logo.png" width="160" alt="Sketch shaper" style="display:block;margin:0 auto;border:0;height:auto;color:#ffffff;font-size:22px;font-weight:700"></td></tr>
<tr><td class="em-body" style="padding:40px 40px 32px">
<h1 class="em-h" style="margin:0 0 16px;font-size:24px;line-height:1.3;font-weight:700;color:#111827">${esc(heading)}</h1>
${paragraphs.map(p).join("\n")}
${itemRows}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px"><tr><td align="center" bgcolor="#16a34a" style="background:#16a34a;border-radius:8px"><a href="${esc(button.url)}" style="display:inline-block;padding:14px 32px;color:#ffffff;font-size:16px;font-weight:700;text-decoration:none;border-radius:8px">${esc(button.label)}</a></td></tr></table>
<p class="em-muted" style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#6b7280">Button not working? Copy and paste this link into your browser:</p>
<p style="margin:0 0 16px;font-size:13px;line-height:1.5;word-break:break-all"><a href="${esc(button.url)}" style="color:#16a34a;word-break:break-all">${esc(button.url)}</a></p>
${note ? `<p class="em-muted" style="margin:0;font-size:14px;line-height:1.5;color:#6b7280">${esc(note)}</p>` : ""}
</td></tr>
<tr><td style="padding:0 40px"><div style="border-top:1px solid #e5e7eb;font-size:0;line-height:0">&nbsp;</div></td></tr>
<tr><td align="center" style="padding:24px 40px 32px;font-size:12px;line-height:1.6;color:#9ca3af">
<p style="margin:0 0 8px;color:#9ca3af">${esc(footerReason)}</p>
<p style="margin:0 0 8px;color:#9ca3af">Sketch shaper &middot; <a href="${esc(site())}" style="color:#9ca3af">${esc(host)}</a> &middot; <a href="mailto:desk@sketchshaper.com" style="color:#9ca3af">desk@sketchshaper.com</a></p>
<p style="margin:0;color:#9ca3af">&copy; ${year} Sketch shaper</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  const text = [
    heading,
    ...paragraphs,
    ...(items.length ? [items.map((i) => `- ${i.text}: ${i.url}`).join("\n")] : []),
    `${button.label}: ${button.url}`,
    ...(note ? [note] : []),
    `—\nSketch shaper\n${site()}\ndesk@sketchshaper.com`,
  ].join("\n\n");
  return { text, html };
};

const branded = (t) => ({ subject: t.subject, ...brandedEmail(t) });

export const verifyEmail = (token) =>
  branded({
    subject: "Confirm your email address",
    preheader: "Confirm your email to finish setting up your Sketch shaper account. The link expires in 10 minutes.",
    heading: "Confirm your email address",
    paragraphs: ["Thanks for signing up for Sketch shaper. Please confirm that this is your email address to finish creating your account."],
    button: { label: "Confirm email address", url: `${site()}/verify-email?token=${token}` },
    note: "This link expires in 10 minutes. If it has expired, sign in and ask for a new one. If you didn't create a Sketch shaper account, you can safely ignore this email.",
    footerReason: "You're receiving this email because someone signed up for Sketch shaper with this address.",
  });

export const welcomeEmail = (name) => {
  const firstName = String(name || "").trim().split(/\s+/)[0].slice(0, 40);
  return branded({
    subject: "Welcome to Sketch shaper",
    preheader: "Your account is ready. Here's how to get started.",
    heading: firstName ? `Welcome, ${firstName}!` : "Welcome to Sketch shaper!",
    paragraphs: [
      "Your account is confirmed and ready to use. We're glad to have you here.",
      "Sketch shaper is your library of free SketchUp models and textures, ready to download and drop straight into your projects.",
    ],
    items: [
      { text: "Browse models and textures", url: `${site()}/` },
      { text: "Get the SketchUp extension to import models without leaving SketchUp", url: `${site()}/extension` },
      { text: "Unlock more with Pro", url: `${site()}/pricing` },
    ],
    button: { label: "Start exploring", url: `${site()}/` },
    note: "Questions or ideas? Just reply to this email or write to desk@sketchshaper.com. We read every message.",
    footerReason: "You're receiving this email because you created a Sketch shaper account.",
  });
};

export const resetPassword = (token) => ({
  subject: "Reset your password",
  ...wrap(
    "Reset your password",
    ["We received a request to reset your password.", "The link works for 1 hour. If this was not you, you can ignore this email and your password stays the same."],
    `${site()}/reset-password?token=${token}`,
  ),
});

export const passwordChanged = () => ({
  subject: "Your password was changed",
  ...wrap("Your password was changed", ["The password for your Sketch shaper account was just changed.", "If this was not you, reset your password right away and contact us."]),
});

export const alreadyRegistered = () => ({
  subject: "You already have an account",
  ...wrap("You already have an account", ["Someone tried to sign up with this email, but an account already exists.", `You can sign in at ${site()}/login, or reset your password from the sign-in page.`]),
});
