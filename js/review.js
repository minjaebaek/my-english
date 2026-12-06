import { DAY } from "./storage.js";

export function matchesMode(sentence, mode) {
  return mode === "all" || sentence.isMemorized === (mode === "memorized");
}

export function overdue(sentence, days, now = Date.now()) {
  return sentence.lastReviewedAt !== null && now - Date.parse(sentence.lastReviewedAt) >= days * DAY;
}

export function byOldestReview(a, b) {
  if (a.lastReviewedAt === null || b.lastReviewedAt === null) {
    return Number(a.lastReviewedAt === null) - Number(b.lastReviewedAt === null);
  }
  return Date.parse(a.lastReviewedAt) - Date.parse(b.lastReviewedAt);
}

export function studyCandidates({ sentences, settings }, now = Date.now()) {
  const { mode, filter, customDays } = settings;
  const pool = sentences.filter(sentence => matchesMode(sentence, mode));
  if (filter === "any") return pool;
  if (filter === "never") return pool.filter(sentence => sentence.lastReviewedAt === null);
  if (filter === "oldest") return pool.sort(byOldestReview);
  return pool.filter(sentence => overdue(sentence, filter === "custom" ? customDays : Number(filter), now));
}

export function recordReview(sentence, iso = new Date().toISOString()) {
  sentence.lastReviewedAt = iso;
  sentence.reviewCount = Math.min(Number.MAX_SAFE_INTEGER, sentence.reviewCount + 1);
}

export function statistics(sentences, now = Date.now()) {
  const memorized = sentences.filter(sentence => sentence.isMemorized).length;
  const total = sentences.length;
  return {
    total, memorized, pending: total - memorized, rate: total ? Math.round(100 * memorized / total) : 0,
    overdue: [3, 7, 30].map(days => sentences.filter(sentence => overdue(sentence, days, now)).length),
    never: sentences.filter(sentence => sentence.lastReviewedAt === null).length,
  };
}
