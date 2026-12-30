// The payment numbers, worked out from Polar's lists. Pure: no database, no settings, no clock (`now` is passed).
// Money is whole cents and only USD is ever added up; months are UTC.

const PLANS = ["early_access", "pro", "sponsor"];
const PERIODS = ["monthly", "yearly"];
const PERIOD_OF_INTERVAL = { month: "monthly", year: "yearly" };
const KINDS = { subscription_create: "new", subscription_cycle: "renewal", subscription_update: "change" };
const STATUSES = { paid: "paid", refunded: "refunded", partially_refunded: "part_refunded" };
const PAYING = ["active", "trialing", "past_due"];
const DAY = 24 * 60 * 60 * 1000;

const sum = (values) => values.reduce((total, value) => total + value, 0);
const time = (value) => Date.parse(value) || 0;
const newest = (field) => (a, b) => time(b[field]) - time(a[field]);
const monthOf = (at) => new Date(at).toISOString().slice(0, 7);
const monthFrom = (date, add) => monthOf(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + add, 1));
const usd = (row) => row.currency?.toLowerCase() === "usd";

// Our member id from Polar's external id, or null
export const accountId = (external) => (/^\d{1,9}$/.test(external) && Number(external) > 0 ? Number(external) : null);

const person = (external, name, email) => ({ id: accountId(external), name: name || null, email: email || null });
const customerOf = ({ customer }) => person(customer?.external_id, customer?.name, customer?.email);
const checkoutPerson = (c) => person(c.external_customer_id, c.customer_name, c.customer_email);
// Every member id Polar's rows point at
export const accountIds = ({ orders, subscriptions, checkouts }) => {
  const external = [...[...orders, ...subscriptions].map((r) => r.customer?.external_id), ...checkouts.map((c) => c.external_customer_id)];
  return [...new Set(external.map(accountId).filter(Boolean))];
};
// One key per person: their account, else their email, else the row itself
export const who = ({ id, email }, rowId) => (id ? `u${id}` : email ? `e${email.toLowerCase()}` : `c${rowId}`);

const planOf = (product) => (PLANS.includes(product?.metadata?.plan) ? product.metadata.plan : "other");
const periodOf = (product, interval = product?.recurring_interval) =>
  PERIODS.includes(product?.metadata?.period) ? product.metadata.period : PERIOD_OF_INTERVAL[interval] || null;

// ----- orders -----

export const countedOrders = (orders) => orders.filter((o) => Object.hasOwn(STATUSES, o.status));
// Polar keeps its fee on a refund, so this can be below 0
const receivedOf = (o) => o.net_amount - o.platform_fee_amount - o.refunded_amount;
const paidOf = (o) => o.total_amount - o.refunded_amount - (o.refunded_tax_amount || 0);
const isRenewalMoney = (o) => ["subscription_cycle", "subscription_update"].includes(o.billing_reason);

export function orderPayment(o) {
  return {
    id: o.id,
    source: "polar",
    at: o.created_at,
    member: customerOf(o),
    plan: planOf(o.product),
    period: periodOf(o.product),
    kind: KINDS[o.billing_reason] || "other",
    price: o.subtotal_amount,
    discount: o.discount_amount,
    discountName: o.discount?.name || null,
    paid: o.total_amount,
    tax: o.tax_amount,
    fee: o.platform_fee_amount,
    refunded: o.refunded_amount,
    received: receivedOf(o),
    currency: o.currency.toUpperCase(),
    status: STATUSES[o.status],
    note: null,
  };
}

// ----- subscriptions -----

const paying = (s) => PAYING.includes(s.status) && !s.ended_at;
const cancelling = (s) => Boolean(s.cancel_at_period_end);
const statusOf = (s) => (s.status === "past_due" ? "declined" : cancelling(s) ? "cancelled" : "renews");
const endOf = (s) => s.ends_at || s.current_period_end;
const subscriptionPeriod = (s) => periodOf(s.product, s.recurring_interval);

// The newest create or renewal order of each subscription: what its price is worked out from
function latestOrders(orders) {
  const latest = new Map();
  for (const o of [...orders].sort(newest("created_at"))) {
    if (["subscription_create", "subscription_cycle"].includes(o.billing_reason) && !latest.has(o.subscription_id)) {
      latest.set(o.subscription_id, o);
    }
  }
  return latest;
}

// The order a subscription's price comes from; none once they moved to another plan, as that price is no longer theirs
const priceOrder = (sub, latest) => {
  const order = latest.get(sub.id);
  return order?.product?.id === sub.product?.id ? order : undefined;
};
const discountedOnce = (o) => o?.discount?.duration === "once";
// The full price of the next payment
const nextPrice = (sub, order) => (discountedOnce(order) ? order.subtotal_amount : sub.amount);

// Money per month, at the full price when the discount was only for that payment
function monthlyValue(sub, order) {
  let amount = order ? order.net_amount : sub.amount;
  if (discountedOnce(order)) {
    const charged = order.subtotal_amount - order.discount_amount;
    amount = charged > 0 ? (order.net_amount * order.subtotal_amount) / charged : order.subtotal_amount;
  }
  return Math.round(subscriptionPeriod(sub) === "yearly" ? amount / 12 : amount);
}

// ----- checkouts -----

export const isPaidCheckout = (c) => ["succeeded", "confirmed"].includes(c.status);
export const unpaidCheckouts = (checkouts) => checkouts.filter((c) => !isPaidCheckout(c));
export const offerIds = (offer) => [offer?.monthly, offer?.yearly].filter(Boolean);

export const checkoutFacts = (c, ids) => ({
  at: c.created_at,
  plan: planOf(c.product),
  period: periodOf(c.product),
  offer: ids.includes(c.discount_id),
});

// The people behind some checkouts, test accounts left out
export function peopleOf(checkouts, test) {
  const people = new Map();
  for (const c of checkouts) {
    const member = checkoutPerson(c);
    if (test.has(member.id)) continue;
    const key = who(member, c.id);
    if (!people.has(key)) people.set(key, []);
    people.get(key).push(c);
  }
  return people;
}

// How many people opened these checkouts, and how many of them paid
function tally(checkouts, test) {
  const people = [...peopleOf(checkouts, test).values()];
  return { people: people.length, paid: people.filter((rows) => rows.some(isPaidCheckout)).length };
}

// ----- members -----

// Someone's own rows, matched by our member id in Polar's external id, never by email
export const rowsOfMember = ({ orders, subscriptions, checkouts }, id) => ({
  orders: countedOrders(orders).filter((o) => accountId(o.customer?.external_id) === id),
  subscriptions: subscriptions.filter((s) => accountId(s.customer?.external_id) === id),
  checkouts: checkouts.filter((c) => accountId(c.external_customer_id) === id),
});

// The short facts for one member's page, from their own rows
export function memberFacts({ orders, subscriptions, checkouts }, offer) {
  // The plan they are on: one that renews before one that is ending or declined
  const live = subscriptions.filter(paying);
  const current = live.find((s) => statusOf(s) === "renews") || live[0];
  const renews = Boolean(current) && statusOf(current) === "renews";
  const [last] = [...checkouts].sort(newest("created_at"));
  const dollars = orders.filter(usd);
  return {
    payingSince: current?.started_at || null,
    renewed: orders.filter((o) => o.billing_reason === "subscription_cycle").length,
    nextAt: renews ? current.current_period_end : null,
    nextAmount: renews && usd(current) ? nextPrice(current, priceOrder(current, latestOrders(orders))) : null,
    endsAt: current && cancelling(current) ? endOf(current) : null,
    checkoutsOpened: checkouts.length,
    lastCheckout: last ? checkoutFacts(last, offerIds(offer)) : null,
    paid: sum(dollars.map(paidOf)),
    received: sum(dollars.map(receivedOf)),
  };
}

// ----- the Payments page -----

// The sale from the settings: shown from its start until 30 days after its end
function offerNumbers(offer, { orders, checkouts, test, now }) {
  const from = Date.parse(offer?.from);
  const until = Date.parse(offer?.until);
  const ids = offerIds(offer);
  if (ids.length < 2 || !(from < until) || now < from || now - until > 30 * DAY) return null;
  const running = now < until;
  const used = (row) => ids.includes(row.discount_id);
  const discount = [...orders, ...checkouts].find((row) => used(row) && row.discount)?.discount;
  // Every checkout gets the discount while the sale runs, so full price is the month it began (or the one before, when it began on the 1st)
  const began = new Date(from);
  const month = monthFrom(began, began.getUTCDate() === 1 ? -1 : 0);
  return {
    name: discount?.name || null,
    percent: discount?.basis_points ? discount.basis_points / 100 : null,
    from: new Date(from).toISOString(),
    until: new Date(until).toISOString(),
    running,
    ...tally(checkouts.filter(used), test),
    received: sum(countedOrders(orders).filter(usd).filter(used).map(receivedOf)),
    fullPrice: { month, ...tally(checkouts.filter((c) => !used(c) && monthOf(c.created_at) === month), test) },
  };
}

export function summarise({ orders, subscriptions, checkouts, testIds = [], offer, now }) {
  const test = new Set(testIds);
  const counted = countedOrders(orders);
  const dollars = counted.filter(usd);
  const latest = latestOrders(counted);
  const ids = offerIds(offer);

  const paidBy = new Map(); // what each person has paid so far
  for (const o of dollars) {
    const key = who(customerOf(o), o.id);
    paidBy.set(key, (paidBy.get(key) || 0) + paidOf(o));
  }
  const paidSoFar = (s) => paidBy.get(who(customerOf(s), s.id)) || 0;
  const row = (s) => ({ id: s.id, member: customerOf(s), plan: planOf(s.product), period: subscriptionPeriod(s) });
  const income = (subs) => sum(subs.filter(usd).map((s) => monthlyValue(s, priceOrder(s, latest))));

  const live = subscriptions.filter(paying);
  const withOrder = new Set(counted.map((o) => o.subscription_id));
  const joined = subscriptions.filter((s) => withOrder.has(s.id)); // people who really became members

  const months = Array.from({ length: 12 }, (_, i) => monthFrom(now, i - 11)).map((month) => {
    const inMonth = dollars.filter((o) => monthOf(o.created_at) === month);
    const money = (renewal) => sum(inMonth.filter((o) => isRenewalMoney(o) === renewal).map(receivedOf));
    return {
      month,
      newMoney: money(false),
      renewalMoney: money(true),
      joined: joined.filter((s) => s.started_at && monthOf(s.started_at) === month).length,
      left: joined.filter((s) => s.ended_at && monthOf(s.ended_at) === month).length,
    };
  });
  const [last, current] = months.slice(-2);
  const thisMonth = dollars.filter((o) => monthOf(o.created_at) === current.month);
  const finished = tally(checkouts.filter((c) => monthOf(c.created_at) === current.month), test);

  const nextMonth = monthFrom(now, 1);
  // A monthly plan that still renews this month pays again next month
  const paysNextMonth = (s) => {
    const due = monthOf(s.current_period_end);
    return due === nextMonth || (due < nextMonth && subscriptionPeriod(s) === "monthly");
  };
  const renewing = live.filter((s) => s.status === "active" && !cancelling(s) && s.current_period_end && paysNextMonth(s));

  const buyers = new Set(counted.map((o) => who(customerOf(o), o.id)));
  const unfinished = [...peopleOf(checkouts, test)]
    .filter(([key, rows]) => !buyers.has(key) && !rows.some(isPaidCheckout))
    .map(([, rows]) => {
      const sorted = [...rows].sort(newest("created_at"));
      const member = checkoutPerson(sorted[0]);
      const plans = sorted.map((c) => ({ plan: planOf(c.product), period: periodOf(c.product) }));
      return {
        key: member.id ? `u${member.id}` : `c${sorted[0].id}`, // never an email: it ends up in addresses
        member,
        plans: [...new Map(plans.map((p) => [`${p.plan} ${p.period}`, p])).values()],
        times: rows.length,
        lastAt: sorted[0].created_at,
        offer: rows.some((c) => ids.includes(c.discount_id)),
      };
    })
    .sort(newest("lastAt"));

  return {
    summary: {
      month: current.month,
      received: current.newMoney + current.renewalMoney,
      beforeFees: sum(thisMonth.map((o) => o.net_amount - o.refunded_amount)),
      receivedLastMonth: last.newMoney + last.renewalMoney,
      monthlyIncome: income(live),
      incomeAfterCancelled: income(live.filter((s) => !cancelling(s))),
      paying: live.length,
      cancelledStillActive: live.filter(cancelling).length,
      peoplePaid: finished.paid,
      people: finished.people,
    },
    months,
    plans: PLANS.map((plan) => {
      const subs = live.filter((s) => planOf(s.product) === plan);
      return { plan, members: subs.length, yearly: subs.filter((s) => subscriptionPeriod(s) === "yearly").length, monthlyIncome: income(subs) };
    }),
    comingUp: live
      .filter((s) => statusOf(s) !== "renews")
      .map((s) => ({
        type: statusOf(s) === "declined" ? "declined" : "ends",
        at: statusOf(s) === "declined" ? s.current_period_end : endOf(s),
        member: customerOf(s),
        plan: planOf(s.product),
        reason: s.customer_cancellation_reason || null,
      }))
      .sort((a, b) => time(a.at) - time(b.at)),
    renewals: {
      month: nextMonth,
      count: renewing.length,
      expected: sum(renewing.filter(usd).map((s) => nextPrice(s, priceOrder(s, latest)))),
    },
    offer: offerNumbers(offer, { orders, checkouts, test, now }),
    payments: counted.map(orderPayment),
    members: live.map((s) => ({
      ...row(s),
      since: s.started_at,
      paidSoFar: paidSoFar(s),
      nextAt: statusOf(s) === "cancelled" ? endOf(s) : s.current_period_end,
      status: statusOf(s),
    })),
    checkouts: unfinished,
    cancellations: joined
      .filter((s) => s.canceled_at || cancelling(s) || s.ended_at)
      .map((s) => ({
        ...row(s),
        cancelledAt: s.canceled_at || s.ended_at || null,
        endsAt: s.ended_at || endOf(s) || null,
        over: s.status === "canceled" || Boolean(s.ended_at),
        reason: s.customer_cancellation_reason || null,
        comment: s.customer_cancellation_comment || null,
        paidSoFar: paidSoFar(s),
      }))
      .sort(newest("cancelledAt")),
  };
}
