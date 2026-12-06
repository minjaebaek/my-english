import { decodeState, newSentence, sentenceKey } from "./storage.js";

export function restoreData(current, text, mode) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("JSON 파일을 읽을 수 없습니다.");
  }
  const { state, duplicates } = decodeState(raw);
  if (mode === "replace") return { state, added: state.sentences.length, duplicates };
  const merged = structuredClone(current);
  const ids = new Set(merged.sentences.map(row => row.id));
  const keys = new Set(merged.sentences.map(sentenceKey));
  let skipped = duplicates;
  for (const row of state.sentences) {
    const key = sentenceKey(row);
    if (keys.has(key)) {
      skipped++;
      continue;
    }
    while (ids.has(row.id)) row.id = newSentence(row.korean, row.english).id;
    merged.sentences.push(row);
    ids.add(row.id);
    keys.add(key);
  }
  return { state: merged, added: merged.sentences.length - current.sentences.length, duplicates: skipped };
}

export async function readUtf8(file) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error("파일을 UTF-8 형식으로 읽을 수 없습니다.");
  }
}

export function download(text, extension, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `my-english-${new Date().toISOString().slice(0, 10)}.${extension}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
