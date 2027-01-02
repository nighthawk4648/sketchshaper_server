import { prisma } from "../../db/prisma.mjs";
import { config } from "../../config/config.mjs";
import { AuthError } from "../auth/auth.service.mjs";
import { polarAccess } from "../pro/pro.service.mjs";
import * as client from "./polar.client.mjs";

export const PLANS = ["early_access", "pro", "sponsor"];
export const PERIODS = ["monthly", "yearly"];
const PERIOD_OF_INTERVAL = { month: "monthly", year: "yearly" };
const PRODUCTS_TTL_MS = 10 * 60 * 1000;

const siteUrl = () => (config.frontend_url || "https://www.sketchshaper.com").replace(/\/+$/, "");

// Polar tells us about every change to a subscription. The newest event for a subscription wins, so a late or
// repeated delivery changes nothing. Returns what happened, for the logs and the tests.
export async function applyEvent(event) {
  const sub = event?.data;
  if (!String(event?.type).startsWith("subscription.") || !sub?.id) return "ignored";

  // A product that lost its metadata, or a customer without our id, must still be able to end a subscription
  // we already know, so the stored row fills the gaps
  const existing = await prisma.polarSubscription.findUnique({ where: { polar_subscription_id: sub.id } });
  // The account was named when the checkout was made (external_customer_id = our SiteUser id)
  const externalId = sub.customer?.external_id;
  const userId = externalId ? Number(externalId) : existing?.site_user_id;
  const namedPlan = sub.product?.metadata?.plan;
  const namedPeriod = sub.product?.metadata?.period || PERIOD_OF_INTERVAL[sub.recurring_interval];
  const plan = PLANS.includes(namedPlan) ? namedPlan : existing?.plan;
  const period = PERIODS.includes(namedPeriod) ? namedPeriod : existing?.period;
  const at = new Date(event.timestamp);
  if (!Number.isInteger(userId) || userId < 1 || !plan || !period || Number.isNaN(at.getTime())) {
    console.error("Polar: ignored a subscription event we cannot place:", event.type, sub.id);
    return "ignored";
  }
  if (!(await prisma.siteUser.findUnique({ where: { id: userId }, select: { id: true } }))) return "ignored";

  // Claiming a subscription that belongs to another account
  if (existing && existing.site_user_id !== userId) return "ignored";

  const data = {
    polar_customer_id: String(sub.customer_id || sub.customer?.id || existing?.polar_customer_id).slice(0, 64),
    plan,
    period,
    status: String(sub.status).slice(0, 20),
    current_period_end: sub.current_period_end ? new Date(sub.current_period_end) : null,
    cancel_at_period_end: Boolean(sub.cancel_at_period_end),
    last_event_at: at,
  };
  // The age check is part of the write itself, so of two events handled at the same moment the older never wins
  const update = () =>
    prisma.polarSubscription.updateMany({
      where: { polar_subscription_id: sub.id, site_user_id: userId, last_event_at: { lte: at } },
      data,
    });
  let { count } = await update();
  if (!count && !existing) {
    try {
      await prisma.polarSubscription.create({ data: { polar_subscription_id: sub.id, site_user_id: userId, ...data } });
      return "applied";
    } catch (err) {
      if (err.code !== "P2002") throw err;
      ({ count } = await update()); // another delivery created the row just now
    }
  }
  return count ? "applied" : "ignored";
}

// Products are found by the plan and period written in their metadata, so the same code works in the sandbox
// and live (their ids differ). The list is kept for a few minutes.
let products = { at: 0, ids: new Map() };
async function productFor(plan, period) {
  if (Date.now() - products.at > PRODUCTS_TTL_MS) {
    const { items = [] } = await client.listProducts();
    const ids = new Map(
      items.filter((p) => !p.is_archived && p.metadata?.plan && p.metadata?.period).map((p) => [`${p.metadata.plan}:${p.metadata.period}`, p.id]),
    );
    products = { at: Date.now(), ids };
  }
  const id = products.ids.get(`${plan}:${period}`);
  if (!id) throw new AuthError("This plan is not available right now.", 503);
  return id;
}

// Is the sale on right now? The website shows the lower prices only when this says so, so both always agree.
export function offerActive(now = Date.now()) {
  const { monthly, yearly, from, until } = config.polar_offer;
  return Boolean(monthly && yearly) && now >= Date.parse(from) && now < Date.parse(until);
}

// The address of Polar's payment page for this plan. Someone who already has a live plan is sent to billing
// instead, so they are not charged twice.
export async function startCheckout(user, plan, period) {
  if (!PLANS.includes(plan) || !PERIODS.includes(period)) throw new AuthError("Choose a plan and a billing period.");
  // Nothing bought would open for a blocked account, and an unconfirmed address may belong to someone else
  if (user.access === "blocked") throw new AuthError("Your account is paused. Please contact us.", 403);
  if (!user.email_verified_at) {
    throw new AuthError("Please confirm your email address first. You can ask for a new link on your account page.", 403);
  }
  const subs = await prisma.polarSubscription.findMany({ where: { site_user_id: user.id } });
  if (polarAccess(subs)) throw new AuthError("You already have a membership. Use Manage billing to change or cancel it.", 409);

  // Polar keeps trying the card for 3 weeks: a new plan now could end in two being paid
  if (subs.some((s) => s.status === "past_due")) {
    throw new AuthError("Your last payment didn't go through. Update your card in Manage billing and your plan continues.", 409);
  }

  const checkout = await client.createCheckout({
    products: [await productFor(plan, period)],
    external_customer_id: String(user.id),
    customer_email: user.email,
    ...(offerActive() && { discount_id: config.polar_offer[period] }),
    success_url: `${siteUrl()}/pricing?checkout=success`,
    return_url: `${siteUrl()}/pricing`,
  });
  return checkout.url;
}

// Polar's billing page (change card, cancel, invoices) for someone who has bought a plan
export async function startPortal(user) {
  if (!(await prisma.polarSubscription.count({ where: { site_user_id: user.id } }))) {
    throw new AuthError("There is no membership to manage.", 404);
  }
  const session = await client.createCustomerSession(String(user.id), `${siteUrl()}/pricing`);
  return session.customer_portal_url;
}
