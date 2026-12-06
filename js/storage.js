export const STORAGE_KEY = "my-english";
export const SCHEMA_VERSION = 1;
export const DAY = 86_400_000;
export const modes = ["pending", "memorized", "all"];
export const filters = ["any", "3", "7", "30", "custom", "never", "oldest"];
export const settingOptions = {
  direction: ["ko-en", "en-ko"],
  mode: modes,
  order: ["sequential", "random"],
  filter: filters,
  theme: ["light", "dark"],
  fontSize: ["normal", "large", "extra"],
};

const defaults = {
  direction: "ko-en", mode: "pending", order: "sequential", filter: "any",
  customDays: 14, theme: "light", fontSize: "normal", currentId: null, deck: [],
};

export function newSentence(korean, english, now = new Date().toISOString()) {
  return {
    id: crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, "0")).join(""),
    korean: korean.trim(), english: english.trim(), isMemorized: false,
    createdAt: now, updatedAt: now, memorizedAt: null, lastReviewedAt: null, reviewCount: 0,
  };
}

export const normalizeText = text => text.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
export const sentenceKey = ({ korean, english }) => JSON.stringify([normalizeText(korean), normalizeText(english)]);

const samples = [
  ["내가 처리할게.", "I'll take care of it.", false, null],
  ["시간을 좀 주세요.", "Give me some time.", false, 4],
  ["좋은 생각이에요.", "That's a great idea.", true, 1],
  ["나중에 다시 연락할게요.", "I'll get back to you later.", false, 8],
  ["천천히 하세요.", "Take your time.", true, 9],
  ["전적으로 동의해요.", "I totally agree.", false, 34],
  ["오랜만이에요.", "It's been a while.", true, 32],
  ["덕분에 도움이 많이 됐어요.", "That was a big help.", false, 2],
  ["생각보다 쉬웠어요.", "It was easier than I thought.", false, null],
  ["필요하면 알려 주세요.", "Let me know if you need anything.", false, 15],
];

export function freshState(withSamples = false, now = Date.now()) {
  const iso = days => new Date(now - days * DAY).toISOString();
  const sentences = withSamples ? samples.map(([korean, english, isMemorized, days]) => ({
    ...newSentence(korean, english, iso(40)), isMemorized,
    memorizedAt: isMemorized ? iso(days + 1) : null,
    lastReviewedAt: days === null ? null : iso(days),
    reviewCount: days === null ? 0 : 1,
  })) : [];
  return { schemaVersion: SCHEMA_VERSION, sentences, settings: { ...defaults, deck: [] } };
}

const isObject = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const isId = value => typeof value === "string" && Boolean(value.trim());
const isISO = value => typeof value === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(`${value.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) === value.slice(0, 10);
export const validDays = value => Number.isInteger(value) && value >= 1 && value <= 36500;

function migrateV0(raw) {
  if (!Array.isArray(raw.sentences)) throw new Error("문장 목록이 없는 파일입니다.");
  return {
    ...raw, schemaVersion: 1,
    sentences: raw.sentences.map(sentence => ({
      isMemorized: false, memorizedAt: null, lastReviewedAt: null, reviewCount: 0,
      ...sentence, updatedAt: sentence?.updatedAt ?? sentence?.createdAt,
    })),
    settings: { ...defaults, ...raw.settings },
  };
}

const migrations = { 0: migrateV0 };

export function decodeState(raw) {
  if (!isObject(raw)) throw new Error("My English 데이터 형식이 아닙니다.");
  let version = Object.hasOwn(raw, "schemaVersion") ? raw.schemaVersion : 0;
  if (!Number.isInteger(version) || version < 0 || version > SCHEMA_VERSION) {
    throw new Error("지원하지 않는 데이터 버전입니다.");
  }
  while (version < SCHEMA_VERSION) {
    raw = migrations[version](raw);
    version = raw.schemaVersion;
  }
  if (!Array.isArray(raw.sentences) || !isObject(raw.settings)) throw new Error("문장 또는 설정 데이터가 없습니다.");
  const ids = new Set();
  const keys = new Set();
  const sentences = [];
  const remapped = new Map();
  const canonical = new Map();
  raw.sentences.forEach((row, index) => {
    if (!isObject(row) || !isId(row.id) || ids.has(row.id) ||
        typeof row.korean !== "string" || !row.korean.trim() ||
        typeof row.english !== "string" || !row.english.trim() ||
        typeof row.isMemorized !== "boolean" || !isISO(row.createdAt) || !isISO(row.updatedAt) ||
        (row.memorizedAt !== null && !isISO(row.memorizedAt)) ||
        (row.lastReviewedAt !== null && !isISO(row.lastReviewedAt)) ||
        !Number.isSafeInteger(row.reviewCount) || row.reviewCount < 0) {
      throw new Error(`${index + 1}번째 문장 데이터가 잘못되었습니다.`);
    }
    ids.add(row.id);
    const { id, korean, english, isMemorized, createdAt, updatedAt, memorizedAt, lastReviewedAt, reviewCount } = row;
    const key = sentenceKey(row);
    if (keys.has(key)) {
      remapped.set(id, canonical.get(key));
      return;
    }
    keys.add(key);
    canonical.set(key, id);
    sentences.push({ id, korean: korean.trim(), english: english.trim(), isMemorized, createdAt, updatedAt, memorizedAt, lastReviewedAt, reviewCount });
  });
  const settings = { ...defaults, ...raw.settings };
  for (const [key, choices] of Object.entries(settingOptions)) {
    if (!choices.includes(settings[key])) throw new Error("지원하지 않는 설정값이 있습니다.");
  }
  if (!validDays(settings.customDays) || (settings.currentId !== null && !isId(settings.currentId)) ||
      !Array.isArray(settings.deck) || !settings.deck.every(isId)) throw new Error("학습 위치 또는 경과일 설정이 잘못되었습니다.");
  settings.currentId = ids.has(settings.currentId) ? remapped.get(settings.currentId) ?? settings.currentId : null;
  settings.deck = [...new Set(settings.deck.filter(id => ids.has(id)).map(id => remapped.get(id) ?? id))];
  const knownSettings = Object.fromEntries(Object.keys(defaults).map(key => [key, settings[key]]));
  return { state: { schemaVersion: SCHEMA_VERSION, sentences, settings: knownSettings }, duplicates: remapped.size };
}

export function createStore(storage) {
  let state = freshState();
  let blocked = false;
  let warning = "";
  let lastSaved;
  try {
    lastSaved = storage.getItem(STORAGE_KEY);
    state = lastSaved === null ? freshState(true) : decodeState(JSON.parse(lastSaved)).state;
    const normalized = JSON.stringify(state);
    if (lastSaved !== normalized) {
      storage.setItem(STORAGE_KEY, normalized);
      lastSaved = normalized;
    }
  } catch {
    blocked = true;
    warning = "저장 데이터를 열거나 저장할 수 없습니다. 다른 탭의 변경 여부와 브라우저 저장 설정을 확인하세요. 기존 데이터는 그대로 유지됩니다.";
  }
  return {
    get state() { return state; },
    get warning() { return warning; },
    save(next, { replace = false } = {}) {
      if (blocked && !replace) throw new Error("저장 데이터를 열 수 없어 변경할 수 없습니다.");
      if (storage.getItem(STORAGE_KEY) !== lastSaved) {
        throw new Error("다른 탭에서 데이터가 변경되었습니다. 이 탭을 새로고침해 주세요.");
      }
      const encoded = JSON.stringify(next);
      storage.setItem(STORAGE_KEY, encoded);
      lastSaved = encoded;
      state = next;
      blocked = false;
      warning = "";
    },
  };
}
