import { prisma } from "../../db/prisma.mjs";
import { config } from "../../config/config.mjs";
import { findMember } from "../members/members.service.mjs";
import { polarData } from "./polarData.mjs";
import { accountIds, memberFacts, orderPayment, rowsOfMember, summarise } from "./summary.mjs";

const newestFirst = (a, b) => Date.parse(b.at) - Date.parse(a.at);

// A payment recorded by hand, in the same shape as Polar's. Never added to any sum.
const manualPayment = (p) => ({
  id: p.id,
  source: "manual",
  at: p.paid_on.toISOString(),
  member: { id: p.site_user_id, name: null, email: null },
  plan: null,
  period: null,
  kind: "manual",
  price: null,
  discount: null,
  discountName: null,
  paid: p.amount_minor,
  tax: null,
  fee: null,
  refunded: null,
  received: null,
  currency: p.currency,
  status: "recorded",
  note: p.note,
});

export async function paymentsPage(now = new Date()) {
  const [data, manual] = await Promise.all([
    polarData().catch(() => null), // the page still opens when Polar cannot be reached
    prisma.manualPayment.findMany(),
  ]);
  // Everyone Polar or a manual payment points at, and the test accounts, in one look
  const ids = [...(data ? accountIds(data) : []), ...manual.map((p) => p.site_user_id)];
  const users = await prisma.siteUser.findMany({
    where: { OR: [{ id: { in: ids } }, { is_test: true }] },
    select: { id: true, name: true, email: true, is_test: true },
  });
  const known = new Map(users.map(({ id, name, email }) => [id, { id, name, email }]));
  // An account that is gone keeps the name and email Polar has, without a link
  const withMembers = (rows) => rows.map((row) => ({ ...row, member: known.get(row.member.id) || { ...row.member, id: null } }));
  const notCounted = users.filter((u) => u.is_test).map((u) => known.get(u.id));
  const byHand = manual.map(manualPayment);

  if (!data) {
    return {
      at: null, stale: false, polarDown: true, summary: null, months: [], plans: [], comingUp: [], renewals: null, offer: null,
      payments: withMembers(byHand.sort(newestFirst)), members: [], checkouts: [], notCounted, cancellations: [],
    };
  }
  const numbers = summarise({ ...data, testIds: notCounted.map((p) => p.id), offer: config.polar_offer, now });
  return {
    at: data.at,
    stale: data.stale,
    polarDown: false,
    ...numbers,
    comingUp: withMembers(numbers.comingUp),
    payments: withMembers([...numbers.payments, ...byHand].sort(newestFirst)),
    members: withMembers(numbers.members),
    checkouts: withMembers(numbers.checkouts),
    notCounted,
    cancellations: withMembers(numbers.cancellations),
  };
}

// What one member paid on Polar, matched by our member id
export async function memberPolar(id) {
  const user = await findMember(id);
  const data = await polarData().catch(() => null);
  if (!data) return { missing: true, at: null, stale: false, payments: [], facts: null };
  const own = rowsOfMember(data, user.id);
  const member = { id: user.id, name: user.name, email: user.email };
  return {
    missing: false,
    at: data.at,
    stale: data.stale,
    payments: own.orders.map((o) => ({ ...orderPayment(o), member })).sort(newestFirst),
    facts: memberFacts(own, config.polar_offer),
  };
}
