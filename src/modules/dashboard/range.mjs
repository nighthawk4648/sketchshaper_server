// Days are UTC, written "YYYY-MM-DD", today included. Pure.
export const DAY = 24 * 60 * 60 * 1000;

export const dayKey = (at) => new Date(at).toISOString().slice(0, 10);
export const startOf = (day) => new Date(`${day}T00:00:00Z`);
export const inside = (at, { from, to }) => dayKey(at) >= from && dayKey(at) <= to;

export function dayList(from, to) {
  const days = [];
  for (let t = startOf(from).getTime(); t <= startOf(to).getTime(); t += DAY) days.push(dayKey(t));
  return days;
}

// The last `days` days and the same number just before them
export function periodOf(value, now = new Date()) {
  const days = [7, 30, 90].includes(Number(value)) ? Number(value) : 30;
  const today = startOf(dayKey(now)).getTime();
  const back = (n) => dayKey(today - n * DAY);
  return { days, range: { from: back(days - 1), to: back(0), beforeFrom: back(2 * days - 1), beforeTo: back(days) } };
}

// "2026-W53": the week belongs to the year its Thursday is in
export function isoWeek(now) {
  const thursday = startOf(dayKey(now));
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
  const week = Math.ceil(((thursday - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / DAY + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

// The first moment after that day
export const endOf = (day) => new Date(startOf(day).getTime() + DAY);
