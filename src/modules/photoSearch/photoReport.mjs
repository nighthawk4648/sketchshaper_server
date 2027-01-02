// The answer of a photo search and the numbers of the report. Pure, so they are tested without the database.
import { IMAGE_SEARCH } from "../search/search.config.mjs";
import { dayKey, dayList, periodOf } from "../dashboard/range.mjs";

const DOWNLOAD_WITHIN = 60 * 60 * 1000;
const MIN_SEARCHES = 10; // fewer say nothing about a subject
const MAX_IMPROVE = 6;
const MAX_MISSING = 8;

// The 30 UTC days with today, and the 30 before them
export const reportRange = (now) => periodOf(30, now).range;

export function answerOf({ outcome, guess_kind, best_score }) {
  if (outcome === "results") return best_score >= IMAGE_SEARCH.closeScore ? "close" : "related";
  return guess_kind === "off" || guess_kind === "missing" ? guess_kind : "none";
}

// The rows of each answer, as answerOf reads them
const other = { outcome: { not: "results" } };
export const ANSWER_WHERE = {
  close: { outcome: "results", best_score: { gte: IMAGE_SEARCH.closeScore } },
  related: { outcome: "results", OR: [{ best_score: null }, { best_score: { lt: IMAGE_SEARCH.closeScore } }] },
  off: { ...other, guess_kind: "off" },
  missing: { ...other, guess_kind: "missing" },
  none: { ...other, guess_kind: { notIn: ["off", "missing"] } },
};

// The visitor was told we don't have it, though a close match was found
export const toldWrong = (search) => answerOf(search) === "missing" && search.best_score >= IMAGE_SEARCH.closeScore;

// Did the member download a model in the hour after a search? null where that cannot be known.
// `savedSince` is the oldest saved download of anyone.
export function downloadMatcher(downloads, savedSince) {
  const times = new Map();
  for (const { site_user_id, created_at } of downloads) {
    if (!times.has(site_user_id)) times.set(site_user_id, []);
    times.get(site_user_id).push(created_at.getTime());
  }
  return ({ site_user_id, created_at }) => {
    if (!site_user_id || !savedSince || created_at < savedSince) return { downloaded: null, downloaded_after: null };
    const waits = (times.get(site_user_id) ?? []).map((at) => at - created_at.getTime()).filter((ms) => ms >= 0 && ms <= DOWNLOAD_WITHIN);
    return { downloaded: waits.length > 0, downloaded_after: waits.length ? Math.floor(Math.min(...waits) / 60_000) : null };
  };
}

const noAnswers = () => ({ close: 0, related: 0, none: 0, missing: 0, off: 0 });
const noDownloads = () => ({ count: 0, total: 0 });
const addDownload = (into, downloaded) => {
  if (downloaded === null) return;
  into.total += 1;
  if (downloaded) into.count += 1;
};
const orNull = (downloads) => (downloads.total ? downloads : null);

// `searches` are the facts of the report's days without test accounts. From DayCount: `firstCounted`, its first day
// of answers, and `beforeSums`, the answers of the 30 days before the report.
export function buildReport({ searches, downloads, savedSince, firstCounted, beforeSums, now }) {
  const { from, to, beforeFrom } = reportRange(now);
  const days = new Map(dayList(from, to).map((day) => [day, { day, close: 0, related: 0, none: 0 }]));
  const answers = noAnswers();
  const whole = { close: 0, total: 0 };
  const part = { close: 0, total: 0 };
  const downloaded = noDownloads();
  const subjects = new Map();
  const missing = new Map();
  const match = downloadMatcher(downloads, savedSince);

  for (const search of searches) {
    const day = days.get(dayKey(search.created_at));
    if (!day) continue;
    const answer = answerOf(search);
    answers[answer] += 1;
    if (answer === "off") continue;
    const got = match(search).downloaded;
    addDownload(downloaded, got);

    if (answer === "missing") {
      const subject = missing.get(search.guess) ?? { guess: search.guess, count: 0, wrong: 0 };
      missing.set(search.guess, subject);
      subject.count += 1;
      if (toldWrong(search)) subject.wrong += 1;
      continue;
    }
    day[answer] += 1;
    const side = search.area ? part : whole;
    side.total += 1;
    if (answer === "close") side.close += 1;
    if (search.guess_kind !== "have") continue;
    const subject = subjects.get(search.guess) ?? { guess: search.guess, searches: 0, close: 0, related: 0, none: 0, downloaded: noDownloads() };
    subjects.set(search.guess, subject);
    subject.searches += 1;
    subject[answer] += 1;
    addDownload(subject.downloaded, got);
  }

  // Nothing to compare with until the daily answers reach back over the whole period before
  let before = null;
  if (firstCounted && dayKey(firstCounted) <= beforeFrom) {
    before = noAnswers();
    for (const { name, count } of beforeSums) if (name in before) before[name] = count;
  }

  const all = answers.close + answers.related + answers.none;
  return {
    from,
    to,
    days: [...days.values()],
    answers,
    before,
    whole,
    part,
    downloaded: orNull(downloaded),
    improve: [...subjects.values()]
      // Shares are compared by cross-multiplying, so equal ones stay equal
      .filter((s) => s.searches >= MIN_SEARCHES && s.close * all < answers.close * s.searches)
      .sort((a, b) => a.close * b.searches - b.close * a.searches || b.searches - a.searches)
      .slice(0, MAX_IMPROVE)
      .map((s) => ({ ...s, downloaded: orNull(s.downloaded) })),
    missing: [...missing.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, MAX_MISSING)
      .map(({ guess, count, wrong }) => ({ guess, count, told_wrong: wrong * 2 >= count })),
  };
}
