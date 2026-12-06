import { recordReview, studyCandidates } from "./review.js";

function shuffle(ids, random) {
  for (let index = ids.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [ids[index], ids[other]] = [ids[other], ids[index]];
  }
  return ids;
}

export function deckFor(state, now = Date.now(), random = Math.random) {
  const ids = studyCandidates(state, now).map(sentence => sentence.id);
  if (state.settings.order !== "random" || state.settings.filter === "oldest") return ids;
  const eligible = new Set(ids);
  const existing = state.settings.deck.filter(id => eligible.has(id));
  const known = new Set(existing);
  return [...existing, ...shuffle(ids.filter(id => !known.has(id)), random)];
}

export function reconcile(state, preferred = state.settings.currentId, now = Date.now()) {
  const ids = deckFor(state, now);
  state.settings.deck = state.settings.order === "random" && state.settings.filter !== "oldest" ? ids : [];
  state.settings.currentId = ids.includes(preferred) ? preferred : ids[0] ?? null;
  return ids;
}

export function changeStudySetting(state, key, value) {
  const settings = state.settings;
  if (settings[key] === value) return;
  settings[key] = value;
  if (["mode", "filter", "customDays", "order"].includes(key)) settings.deck = [];
  if (key === "filter" || key === "customDays") settings.currentId = null;
  reconcile(state);
}

export function visitStep(state, { offset = 1, answered = false, toggle = false } = {}, now = Date.now()) {
  const currentId = state.settings.currentId;
  const before = deckFor(state, now);
  const sentence = state.sentences.find(row => row.id === currentId);
  if (!sentence || !before.includes(currentId)) {
    reconcile(state, null, now);
    return null;
  }
  const iso = new Date(now).toISOString();
  if (answered) recordReview(sentence, iso);
  let undo = null;
  if (toggle) {
    undo = { id: currentId, isMemorized: sentence.isMemorized, memorizedAt: sentence.memorizedAt };
    sentence.isMemorized = !sentence.isMemorized;
    sentence.memorizedAt = sentence.isMemorized ? iso : null;
  }
  const after = new Set(deckFor(state, now));
  if (toggle && after.has(currentId)) {
    reconcile(state, currentId, now);
    return undo;
  }
  const index = before.indexOf(currentId);
  for (let distance = 1; distance <= before.length; distance++) {
    const candidate = before[(index + offset * distance + before.length) % before.length];
    if (after.has(candidate)) {
      reconcile(state, candidate, now);
      return undo;
    }
  }
  reconcile(state, null, now);
  return undo;
}
