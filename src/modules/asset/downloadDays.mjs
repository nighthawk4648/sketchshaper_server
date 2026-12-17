const DAY_MS = 24 * 60 * 60 * 1000;
const dayKey = (date) => date.toISOString().slice(0, 10);

// Last `days` UTC days ending at `today`, oldest first, zeros for days without a row.
// Starts no earlier than the first row, so days before tracking began are left out.
export function fillDownloadDays(rows, today, days = 30) {
  if (!rows.length) return [];
  const counts = new Map(rows.map((r) => [dayKey(r.day), r.count]));
  const end = Date.parse(dayKey(today));
  const first = Math.min(...rows.map((r) => r.day.getTime()));
  const start = Math.max(end - (days - 1) * DAY_MS, first);
  const result = [];
  for (let t = start; t <= end; t += DAY_MS) {
    const day = dayKey(new Date(t));
    result.push({ day, count: counts.get(day) ?? 0 });
  }
  return result;
}
