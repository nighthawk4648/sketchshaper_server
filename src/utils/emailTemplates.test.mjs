import test from "node:test";
import assert from "node:assert/strict";
import { verifyEmail, welcomeEmail } from "./emailTemplates.mjs";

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
