// The parts of the admin panel a limited account can be given, in the order they are shown
export const AREAS = ["dashboard", "catalog", "content", "members", "messages", "photos", "settings"];
const AREA_NAMES = { dashboard: "Dashboard", catalog: "Catalog", content: "Content", members: "Members", messages: "Messages", photos: "Photo searches", settings: "Settings" };

// "Catalog, Content and Members"
export const areaNames = (areas) =>
  areas.map((area) => AREA_NAMES[area]).join(", ").replace(/, ([^,]+)$/, " and $1") || "Nothing yet";

// The known keys of an array, once each, in that order
export const cleanAreas = (value) => (Array.isArray(value) ? AREAS.filter((area) => value.includes(area)) : []);

// The admin object of every answer, from a User row. Full access means everything, whatever the columns say.
export const adminView = (user) => {
  const fullAccess = Boolean(user.full_access);
  return {
    id: user.id,
    name: user.name ?? null,
    email: user.email,
    fullAccess,
    areas: fullAccess ? [...AREAS] : cleanAreas(String(user.areas || "").split(",")),
    canDelete: fullAccess || Boolean(user.can_delete),
  };
};
