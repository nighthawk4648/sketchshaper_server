import { prisma } from "../../db/prisma.mjs";
import { record } from "./adminLog.mjs";

const ACTIONS = { POST: "added", PUT: "changed", PATCH: "changed", DELETE: "deleted" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// The id in the address, read the way the services read it
const idIn = (path) => {
  try {
    return parseInt(decodeURIComponent(path.split("/")[1]), 10);
  } catch {
    return NaN;
  }
};

// The item's stored name, or null
async function nameOf(model, field, id) {
  if (!model || !Number.isInteger(id) || id < 1 || id > 2147483647) return null;
  try {
    const row = await prisma[model].findUnique({ where: { id }, select: { [field]: true } });
    return row?.[field] ?? null;
  } catch (error) {
    console.error("[admin-log]", error.message);
    return null;
  }
}

const counted = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Added items are named by the answer (else what was sent); others by what was stored before the write
const byName = ({ req, data, before, id, field, unnamed }) =>
  req.method === "POST"
    ? { item: data?.[field] || req.body?.[field] || unnamed, itemId: data?.id }
    : { item: before || unnamed, itemId: id };

// One per router, after the access check: every write that succeeds goes into the history.
// `routes` says it differently for a route pattern; null means not recorded.
const logWrites = ({ place, model, field, unnamed = "", idOf = (req) => idIn(req.path), routes = {} }) =>
  async (req, res, next) => {
    if (!ACTIONS[req.method]) return next();
    // Read before the handler runs: a deleted item has no name afterwards
    const id = idOf(req);
    const before = await nameOf(model, field, id);
    const send = res.json;
    res.json = function (body) {
      const describe = routes[req.route?.path];
      if (res.statusCode < 400 && describe !== null) {
        // Not awaited: the answer never waits for the history
        (async () => {
          const entry = await (describe || byName)({ req, data: body?.data, before, id, field, unnamed });
          if (entry) await record({ admin: req.admin, action: ACTIONS[req.method], place, ...entry });
        })().catch((error) => console.error("[admin-log]", error.message));
      }
      return send.call(this, body);
    };
    next();
  };

const named = (place, model, field) => logWrites({ place, model, field });

const day = (value) => {
  const date = new Date(value);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
};

const accessText = ({ access, email, accessUntil } = {}) => {
  if (access === "blocked") return `Blocked ${email}`;
  if (access !== "pro") return `Normal access for ${email}`;
  return `PRO for ${email}${accessUntil ? `, until ${day(accessUntil)}` : ""}`;
};

const payment = ({ before, id }) => ({ item: `Payment of ${before}`, itemId: id });

export const history = {
  assets: logWrites({
    place: "Assets",
    model: "asset",
    field: "name",
    routes: {
      // The pieces of an upload; the finished file is one change
      "/initialize": null,
      "/:id/initialize": null,
      "/upload-chunk": null,
      "/cancel/:uploadSessionId": null,
      "/complete": async ({ data }) => ({ action: "changed", item: await nameOf("asset", "name", data?.asset_id), itemId: data?.asset_id }),
      "/bulk-access-type": ({ req, data }) =>
        data?.count
          ? { action: "changed", item: `${counted(data.count, "asset")} set to ${req.body.access_type === "paid" ? "PRO" : "Free"}` }
          : null,
    },
  }),
  categories: named("Categories", "category", "name"),
  subCategories: named("Sub-categories", "subCategory", "name"),
  blogs: named("Blogs", "blog", "title"),
  sliders: logWrites({
    place: "Slider",
    routes: {
      "/": () => ({ item: "Homepage slider" }),
      "/on": ({ req }) => ({ item: `Slider switched ${req.body.is_on ? "on" : "off"}` }),
    },
  }),
  popup: logWrites({
    place: "Pop-up",
    routes: {
      "/": () => ({ item: "Pop-up" }),
      "/on": ({ req }) => ({ item: `Pop-up switched ${req.body.is_on ? "on" : "off"}` }),
      "/again": () => ({ action: "changed", item: "Pop-up shown to everyone again" }),
    },
  }),
  supportedBy: logWrites({
    place: "Supported by",
    routes: {
      "/": () => ({ item: "Supported by" }),
      "/on": ({ req }) => ({ item: `Supported by switched ${req.body.is_on ? "on" : "off"}` }),
    },
  }),
  pages: named("Footer pages", "page", "title"),
  social: logWrites({ place: "Social", routes: { "/": () => ({ item: "Social links" }) } }),
  gallery: logWrites({
    place: "Gallery",
    model: "gallery",
    field: "title",
    unnamed: "Picture",
    // A bulk delete of one picture is named by its title
    idOf: (req) => (req.body?.ids?.length === 1 ? req.body.ids[0] : idIn(req.path)),
    routes: {
      "/order": () => ({ item: "Order of the pictures" }),
      "/shown": ({ req }) => ({
        item: `${counted(new Set(req.body.ids).size, "picture")} ${req.body.is_shown ? "shown" : "hidden"}`,
      }),
      "/delete": ({ data, before, id }) =>
        data?.count
          ? {
              action: "deleted",
              item: data.count === 1 ? before || "1 picture" : counted(data.count, "picture"),
              itemId: data.count === 1 ? id : null,
            }
          : null,
    },
  }),
  general: logWrites({
    place: "Application settings",
    routes: {
      "/site": () => ({ item: "Application settings" }),
      "/site/bar": ({ req }) => ({ item: `Announcement bar switched ${req.body.is_on ? "on" : "off"}` }),
      "/about-us": null, // not part of the admin panel
    },
  }),
  photoSearches: logWrites({
    place: "Photo searches",
    routes: {
      "/delete": ({ data }) => (data?.count ? { action: "deleted", item: counted(data.count, "photo") } : null),
    },
  }),
  members: logWrites({
    place: "Members",
    model: "siteUser",
    field: "email",
    routes: {
      "/:id/access": ({ data, id }) => ({ item: accessText(data), itemId: id }),
      "/:id/test": ({ before, id }) => ({ item: before, itemId: id }),
      "/:id/payments": payment,
      "/:id/payments/:paymentId": payment,
    },
  }),
  messages: logWrites({
    place: "Messages",
    model: "contactMessage",
    field: "name",
    routes: {
      "/:id": ({ before, id }) => ({ item: `Message from ${before}`, itemId: id }),
      "/:id/status": null, // marking as read
    },
  }),
};
