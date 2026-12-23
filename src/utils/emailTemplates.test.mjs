import test from "node:test";
import assert from "node:assert/strict";
import { teamAdded, teamRemoved, verifyEmail, welcomeEmail } from "./emailTemplates.mjs";

test("verification email: subject, link, 10 minute lifetime in html and text", () => {
  const m = verifyEmail("tok-123");
  assert.equal(m.subject, "Confirm your email address");
  assert.match(m.html, /^<!DOCTYPE html>/);
  assert.match(m.html, /verify-email\?token=tok-123/);
  assert.match(m.html, /10 minutes/);
  assert.match(m.text, /Confirm email address: https?:\/\/\S+\/verify-email\?token=tok-123/);
  assert.match(m.text, /10 minutes/);
  assert.doesNotMatch(m.html + m.text, /24 hours/);
});

test("welcome email: first name only, escaped, with the three linked sections, two buttons and socials", () => {
  const m = welcomeEmail("  Alex Smith ");
  assert.equal(m.subject, "Welcome to Sketch shaper");
  assert.match(m.html, /Welcome, Alex!/);
  assert.doesNotMatch(m.html, /ready to use/);
  assert.match(m.html, /href="https?:\/\/\S+\/extension"[^>]*>SketchUp extension</);
  assert.match(m.html, /href="https?:\/\/\S+\/pricing"[^>]*>Sketch shaper PRO</);
  assert.match(m.html, /icon-pro\.png/);
  assert.match(m.html, /social-youtube\.png/);
  assert.doesNotMatch(m.html, /Button not working/, "two buttons: no single-link fallback");
  assert.match(m.text, /Sketch shaper PRO \(https?:\/\/\S+\/pricing\)/);
  assert.match(m.text, /Start exploring: https?:\/\/\S+\//);
  assert.match(m.text, /Get PRO: https?:\/\/\S+\/pricing/);

  const evil = welcomeEmail("<script>alert(1)</script>");
  assert.doesNotMatch(evil.html, /<script>/);
  assert.match(evil.html, /&lt;script&gt;/);
});

test("welcome email without a name uses the generic heading", () => {
  assert.match(welcomeEmail(null).html, /Welcome to Sketch shaper!/);
  assert.match(welcomeEmail("   ").html, /Welcome to Sketch shaper!/);
});

test("team added email: who added them, the right button, name escaped, short and never in the subject", () => {
  const m = teamAdded({ ownerName: "  Alex \n  Smith ", hasAccount: true });
  assert.equal(m.subject, "You've been added to a Sketch shaper Studio team");
  assert.match(m.text, /Alex Smith added you to their Sketch shaper Studio team\./);
  assert.match(m.text, /PRO models on the website and in SketchUp, at no cost to you/);
  assert.match(m.text, /use this email address/);
  assert.match(m.text, /Sign in: https?:\/\/\S+\/login\?team=1\n/);
  assert.match(m.text, /you can ignore this email/);
  assert.doesNotMatch(m.text, /signup/);

  const fresh = teamAdded({ ownerName: null, hasAccount: false });
  assert.match(fresh.text, /A Sketch shaper member added you/);
  assert.match(fresh.text, /Create your free account: https?:\/\/\S+\/signup\?team=1\n/);

  const evil = teamAdded({ ownerName: `<script>${"x".repeat(100)}`, hasAccount: false });
  assert.doesNotMatch(evil.html, /<script>/);
  assert.match(evil.html, /&lt;script&gt;x{52} added you/);
  assert.doesNotMatch(evil.subject, /script|xxx/);
});

test("team removed email: the account stays, with a link to the plans", () => {
  const m = teamRemoved();
  assert.equal(m.subject, "You're no longer in a Sketch shaper Studio team");
  assert.match(m.text, /Your account stays/);
  assert.match(m.text, /See the plans: https?:\/\/\S+\/pricing/);
});
