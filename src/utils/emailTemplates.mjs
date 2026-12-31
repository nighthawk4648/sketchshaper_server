import { config } from "../config/config.mjs";

const site = () => (config.frontend_url || "https://www.sketchshaper.com").replace(/\/+$/, "");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// The address members write to. Application settings keeps it current (see siteSettings.service).
let supportEmail = "support@sketchshaper.com";
export const setSupportEmail = (address) => {
  supportEmail = address;
};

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
// Colours follow the website: header = action tint, buttons = action green / PRO gold with dark text.
const LINK = "#16a34a"; // the site's mint (#4FDB86) is too light to read as text on a white card
const BUTTON_COLORS = { primary: "#4FDB86", pro: "#E8C96A" };
const SOCIALS = [
  ["facebook", "Facebook", "https://www.facebook.com/sketchshaper"],
  ["instagram", "Instagram", "https://www.instagram.com/sketchshaper"],
  ["youtube", "YouTube", "https://www.youtube.com/@sketchshaper"],
  ["x", "X", "https://twitter.com/sketchshaper"],
];

// paragraphs: strings, or { text, size, gapAfter } for one that needs its own size or extra space below
// sections: [{ icon, title, url, text }]; buttons: [{ label, url, kind }]; one button also gets a copy-the-link fallback
const brandedEmail = ({ subject, preheader, heading, paragraphs = [], sections = [], buttons, note, socials = false, footerReason }) => {
  const host = site().replace(/^https?:\/\//, "");
  const year = new Date().getFullYear();
  const pad = "&#847;&zwnj;&nbsp;".repeat(30);
  const img = (file) => `${site()}/email/${file}`;
  const p = (para) => {
    const { text, size = 16, gapAfter = 16 } = typeof para === "string" ? { text: para } : para;
    return `<p class="em-text" style="margin:0 0 ${gapAfter}px;font-size:${size}px;line-height:1.6;color:#1f2937">${esc(text)}</p>`;
  };
  const sectionRows = sections.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:8px 0 8px">${sections
        .map(
          (s) => `<tr><td width="64" valign="top" style="padding:12px 16px 12px 0"><img src="${img(s.icon)}" width="48" height="48" alt="" style="display:block;border:0;width:48px;height:48px"></td>
<td valign="top" style="padding:12px 0"><a href="${esc(s.url)}" style="color:${LINK};text-decoration:none;font-size:17px;font-weight:700;line-height:1.4">${esc(s.title)}</a>
<p class="em-text" style="margin:4px 0 0;font-size:15px;line-height:1.6;color:#374151">${esc(s.text)}</p></td></tr>`,
        )
        .join("\n")}</table>`
    : "";
  const buttonCells = buttons
    .map(
      (b) => `<td align="center" bgcolor="${BUTTON_COLORS[b.kind || "primary"]}" style="background:${BUTTON_COLORS[b.kind || "primary"]};border-radius:8px"><a href="${esc(b.url)}" style="display:inline-block;padding:14px 28px;color:#070B14;font-size:16px;font-weight:700;text-decoration:none;border-radius:8px">${esc(b.label)}</a></td>`,
    )
    .join(`<td width="12" style="font-size:0;line-height:0">&nbsp;</td>`);
  const fallback =
    buttons.length === 1
      ? `<p class="em-muted" style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#6b7280">Button not working? Copy and paste this link into your browser:</p>
<p style="margin:0 0 16px;font-size:13px;line-height:1.5;word-break:break-all"><a href="${esc(buttons[0].url)}" style="color:${LINK};word-break:break-all">${esc(buttons[0].url)}</a></p>`
      : "";
  const socialRow = socials
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto 16px"><tr>${SOCIALS.map(
        ([file, label, url]) => `<td style="padding:0 6px"><a href="${url}"><img src="${img(`social-${file}.png`)}" width="36" height="36" alt="${label}" style="display:block;border:0;width:36px;height:36px"></a></td>`,
      ).join("")}</tr></table>`
    : "";
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<title>${esc(subject)}</title>
<style>
@media (max-width:600px){.em-body{padding:28px 24px !important}.em-head{padding:20px 24px !important}}
@media (prefers-color-scheme: dark){.em-bg{background:#030712 !important}.em-card{background:#111827 !important}.em-text{color:#e5e7eb !important}.em-h{color:#f9fafb !important}.em-muted{color:#9ca3af !important}}
</style>
</head>
<body class="em-bg" style="margin:0;padding:0;background:#f4f5f7;font-family:${FONT}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}${pad}</div>
<table role="presentation" class="em-bg" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#f4f5f7">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" class="em-card" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;font-family:${FONT};font-size:16px;line-height:1.6;color:#1f2937">
<tr><td class="em-head" bgcolor="#162C1F" style="background:#162C1F;padding:22px 40px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle" style="padding-right:14px"><img src="${img("logo.png")}" width="56" height="56" alt="" style="display:block;border:0;width:56px;height:56px"></td>
<td valign="middle" style="font-size:26px;line-height:1.2;font-weight:600;letter-spacing:-0.5px;color:#EEF3E6">Sketch <span style="color:#4FDB86">shaper</span></td>
</tr></table></td></tr>
<tr><td class="em-body" style="padding:40px 40px 32px">
<h1 class="em-h" style="margin:0 0 16px;font-size:24px;line-height:1.3;font-weight:700;color:#111827">${esc(heading)}</h1>
${paragraphs.map(p).join("\n")}
${sectionRows}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:32px auto 32px"><tr>${buttonCells}</tr></table>
${fallback}
${note ? `<p class="em-muted" style="margin:0;font-size:14px;line-height:1.5;color:#6b7280">${esc(note)}</p>` : ""}
</td></tr>
<tr><td style="padding:0 40px"><div style="border-top:1px solid #e5e7eb;font-size:0;line-height:0">&nbsp;</div></td></tr>
<tr><td align="center" style="padding:24px 40px 32px;font-size:12px;line-height:1.6;color:#9ca3af">
${socialRow}
<p style="margin:0 0 8px;color:#9ca3af">${esc(footerReason)}</p>
<p style="margin:0 0 8px;color:#9ca3af">Sketch shaper &middot; <a href="${esc(site())}" style="color:#9ca3af">${esc(host)}</a> &middot; <a href="mailto:${esc(supportEmail)}" style="color:#9ca3af">${esc(supportEmail)}</a></p>
<p style="margin:0;color:#9ca3af">&copy; ${year} Sketch shaper</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  const text = [
    heading,
    ...paragraphs.map((para) => (typeof para === "string" ? para : para.text)),
    ...sections.map((s) => `${s.title} (${s.url})\n${s.text}`),
    buttons.map((b) => `${b.label}: ${b.url}`).join("\n"),
    ...(note ? [note] : []),
    ...(socials ? [`Follow us: ${SOCIALS.map(([, label, url]) => `${label} ${url}`).join(" · ")}`] : []),
    `—\nSketch shaper\n${site()}\n${supportEmail}`,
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
    buttons: [{ label: "Confirm email address", url: `${site()}/verify-email?token=${token}` }],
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
      { text: "We're glad to have you here.", size: 17, gapAfter: 26 },
      "Sketch shaper is your library of free SketchUp models and textures, ready to download and drop straight into your projects.",
    ],
    sections: [
      {
        icon: "icon-extension.png",
        title: "SketchUp extension",
        url: `${site()}/extension`,
        text: "Our free extension brings the whole Sketch shaper library inside SketchUp. Search, preview and import models and textures straight into your scene, without switching to a browser.",
      },
      {
        icon: "icon-website.png",
        title: "The website",
        url: `${site()}/`,
        text: "Browse free 3D models and PBR textures that work with V-Ray, Enscape, Lumion, D5 and more. Download what you need and use it in your projects and client renders, with no licence fees.",
      },
      {
        icon: "icon-pro.png",
        title: "Sketch shaper PRO",
        url: `${site()}/pricing`,
        text: "Unlock every PRO model, get them right inside the SketchUp extension, browse without ads and request a model for our library each month.",
      },
    ],
    buttons: [
      { label: "Start exploring", url: `${site()}/` },
      { label: "Get PRO", url: `${site()}/pricing`, kind: "pro" },
    ],
    note: `Questions or ideas? Just reply to this email or write to ${supportEmail}. We read every message.`,
    socials: true,
    footerReason: "You're receiving this email because you created a Sketch shaper account.",
  });
};

export const teamAdded = ({ ownerName, hasAccount }) => {
  // The name is whatever its owner typed, so it is kept short and out of the subject
  const who = String(ownerName || "").replace(/\s+/g, " ").trim().slice(0, 60) || "A Sketch shaper member";
  return branded({
    subject: "You've been added to a Sketch shaper Studio team",
    preheader: "PRO models on the website and in SketchUp, at no cost to you.",
    heading: "You've been added to a Studio team",
    paragraphs: [
      `${who} added you to their Sketch shaper Studio team.`,
      "It gives you PRO models on the website and in SketchUp, at no cost to you.",
      "To use it, you must use this email address, the one this message was sent to.",
    ],
    buttons: [
      hasAccount
        ? { label: "Sign in", url: `${site()}/login?team=1` }
        : { label: "Create your free account", url: `${site()}/signup?team=1` },
    ],
    note: "If you weren't expecting this, you can ignore this email.",
    footerReason: "You're receiving this email because a Studio team owner added this address to their team.",
  });
};

export const teamRemoved = () =>
  branded({
    subject: "You're no longer in a Sketch shaper Studio team",
    preheader: "Your account stays. PRO from the team has ended.",
    heading: "You're no longer in a Studio team",
    paragraphs: ["You've been removed from a Sketch shaper Studio team.", "Your account stays, but the PRO access you had from the team has ended."],
    buttons: [{ label: "See the plans", url: `${site()}/pricing` }],
    footerReason: "You're receiving this email because you were in a Sketch shaper Studio team.",
  });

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

// The token is after "#", so it never reaches a server's log
const adminLink = (token) => `${config.admin_url}/set-password#${token}`;

export const adminInvite = ({ invitedBy, token }) => ({
  subject: "You're invited to the Sketch shaper admin panel",
  ...wrap(
    "You're invited to the Sketch shaper admin panel",
    [`${invitedBy} invited you to the Sketch shaper admin panel.`, "Open the link to choose your password. It works for 3 days."],
    adminLink(token),
  ),
});

export const adminResetPassword = (token) => ({
  subject: "Reset your admin password",
  ...wrap(
    "Reset your admin password",
    ["We received a request to reset your password for the Sketch shaper admin panel.", "The link works for 1 hour. If this was not you, you can ignore this email and your password stays the same."],
    adminLink(token),
  ),
});

export const adminPasswordChanged = () => ({
  subject: "Your admin password was changed",
  ...wrap("Your admin password was changed", ["The password for your Sketch shaper admin account was just changed.", "If this was not you, reset your password right away and tell whoever manages the admin panel."]),
});
