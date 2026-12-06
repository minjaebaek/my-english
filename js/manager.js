import { byOldestReview, matchesMode } from "./review.js";
import { newSentence, normalizeText, sentenceKey } from "./storage.js";

export function saveSentence(sentences, korean, english, id = null) {
  const draft = { korean: korean.trim(), english: english.trim() };
  if (!draft.korean || !draft.english) throw new Error("한글과 영어 문장을 모두 입력하세요.");
  if (sentences.some(row => row.id !== id && sentenceKey(row) === sentenceKey(draft))) {
    throw new Error("이미 같은 한글·영어 문장이 있습니다.");
  }
  if (id === null) {
    sentences.push(newSentence(draft.korean, draft.english));
    return;
  }
  const row = sentences.find(sentence => sentence.id === id);
  if (!row) throw new Error("수정할 문장을 찾을 수 없습니다.");
  Object.assign(row, draft, { updatedAt: new Date().toISOString() });
}

export function listSentences(sentences, search, mode, sort) {
  const query = normalizeText(search);
  const rows = sentences.filter(row => matchesMode(row, mode) &&
    [row.korean, row.english].some(text => normalizeText(text).includes(query)));
  if (sort.startsWith("review")) {
    return rows.sort((a, b) => {
      if (a.lastReviewedAt === null || b.lastReviewedAt === null) return byOldestReview(a, b);
      return sort === "review-old" ? byOldestReview(a, b) : byOldestReview(b, a);
    });
  }
  return rows.sort((a, b) => (Date.parse(a.createdAt) - Date.parse(b.createdAt)) * (sort === "created-old" ? 1 : -1));
}

function parseRows(text, separator) {
  const rows = [];
  let fields = [];
  let field = "";
  let quoted = false;
  let closed = false;
  let invalid = false;
  let line = 1;
  let start = 1;

  function finishField() {
    fields.push(field);
    field = "";
    quoted = false;
    closed = false;
  }

  function finishRow() {
    const hadQuotedField = closed;
    finishField();
    if (invalid || hadQuotedField || fields.length > 1 || fields[0].trim()) {
      rows.push({ fields, line: start, message: invalid ? "따옴표 형식 오류" : undefined });
    }
    fields = [];
    invalid = false;
  }

  text = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "\r" || char === "\n") {
      const crlf = char === "\r" && text[index + 1] === "\n";
      if (crlf) index++;
      line++;
      if (quoted) {
        field += crlf ? "\r\n" : char;
      } else {
        finishRow();
        start = line;
      }
    } else if (quoted) {
      if (char !== '"') {
        field += char;
      } else if (text[index + 1] === '"') {
        field += '"';
        index++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (char === separator) {
      finishField();
    } else if (char === '"' && !field && !closed) {
      quoted = true;
    } else {
      if (closed || char === '"') invalid = true;
      field += char;
    }
  }
  invalid ||= quoted;
  finishRow();
  return rows;
}

export function previewCSV(text, existing, allowTabs = false) {
  const tabRows = allowTabs ? parseRows(text, "\t") : [];
  const rows = tabRows.some(row => !row.message && row.fields.length === 2) ? tabRows : parseRows(text, ",");
  return previewRows(rows, existing);
}

export function previewRows(rows, existing, localizedHeaders = false) {
  const first = rows[0];
  if (first && !first.message && first.fields.length === 2) {
    const [korean, english] = first.fields.map(normalizeText);
    const standard = korean === "korean" && english === "english";
    const localized = localizedHeaders && ["한글", "한국어", "한글 문장", "korean"].includes(korean) &&
      ["영어", "영어 문장", "english"].includes(english);
    if (standard || localized) rows = rows.slice(1);
  }
  const known = new Set(existing.map(sentenceKey));
  return rows.map(({ fields, line, message }) => {
    if (message) return { line, status: "error", message };
    if (fields.length !== 2 || fields.some(value => !value.trim())) {
      return { line, status: "error", message: "내용이 있는 한글·영어 두 열이 필요합니다." };
    }
    const [korean, english] = fields.map(value => value.trim());
    const key = sentenceKey({ korean, english });
    const status = known.has(key) ? "duplicate" : "valid";
    known.add(key);
    return { line, status, korean, english };
  });
}

export function exportCSV(sentences) {
  const quote = value => /[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  return "\uFEFF" + ["korean,english", ...sentences.map(row => `${quote(row.korean)},${quote(row.english)}`)].join("\r\n") + "\r\n";
}
