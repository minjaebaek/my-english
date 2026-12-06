import assert from "node:assert/strict";
import test from "node:test";
import { restoreData } from "../js/backup.js";
import { exportCSV, listSentences, previewCSV, saveSentence } from "../js/manager.js";
import { overdue, statistics, studyCandidates } from "../js/review.js";
import { createStore, DAY, decodeState, freshState, STORAGE_KEY } from "../js/storage.js";
import { changeStudySetting, reconcile, visitStep } from "../js/study.js";

const now = Date.parse("2026-06-01T12:00:00Z");
const seeded = () => {
  const state = freshState(true, now);
  reconcile(state, null, now);
  return state;
};

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

test("최초 샘플, 모드별 집계, 경과일 경계 및 복습 이력 구분", () => {
  const state = seeded();
  assert.deepEqual(statistics(state.sentences, now), {
    total: 10, memorized: 3, pending: 7, rate: 30, overdue: [6, 5, 2], never: 2,
  });
  assert.equal(statistics([]).rate, 0);
  assert.equal(studyCandidates(state, now).length, 7);
  state.settings.mode = "memorized";
  assert.equal(studyCandidates(state, now).length, 3);
  state.settings.mode = "all";
  for (const [filter, count] of [["3", 6], ["7", 5], ["30", 2], ["never", 2], ["custom", 3]]) {
    state.settings.filter = filter;
    assert.equal(studyCandidates(state, now).length, count);
  }
  state.settings.filter = "oldest";
  const results = studyCandidates(state, now);
  assert.equal(results[0].korean, "전적으로 동의해요.");
  assert.equal(results.at(-1).lastReviewedAt, null);
  const boundary = { lastReviewedAt: new Date(now - 3 * DAY).toISOString() };
  assert.equal(overdue(boundary, 3, now), true);
  assert.equal(overdue(boundary, 3, now - 1), false);
});

test("순차 순환·랜덤 중복 없는 사이클·실제 이전 카드·위치 복원", () => {
  const state = seeded();
  const first = state.settings.currentId;
  const sequential = reconcile(state, first, now);
  visitStep(state, { offset: -1 }, now);
  assert.equal(state.settings.currentId, sequential.at(-1));
  visitStep(state, { offset: 1 }, now);
  assert.equal(state.settings.currentId, first);
  changeStudySetting(state, "order", "random");
  const deck = [...state.settings.deck];
  assert.equal(new Set(deck).size, sequential.length);
  const visited = [];
  for (let turn = 0; turn < deck.length; turn++) {
    visited.push(state.settings.currentId);
    visitStep(state, {}, now);
  }
  assert.equal(new Set(visited).size, deck.length);
  assert.equal(state.settings.currentId, first);
  visitStep(state, { offset: -1 }, now);
  assert.equal(state.settings.currentId, visited.at(-1));
  assert.deepEqual(decodeState(JSON.parse(JSON.stringify(state))).state.settings, state.settings);
});

test("확인한 정답만 복습 기록, 상태 변경 후 다음 대상과 완료 복습 유지", () => {
  const state = seeded();
  const original = state.sentences[0];
  visitStep(state, {}, now);
  assert.equal(original.reviewCount, 0);
  visitStep(state, { offset: -1 }, now);
  const undo = visitStep(state, { toggle: true, answered: true }, now);
  assert.equal(undo.isMemorized, false);
  assert.equal(original.reviewCount, 1);
  assert.equal(original.lastReviewedAt, new Date(now).toISOString());
  assert.equal(original.memorizedAt, original.lastReviewedAt);
  assert.equal(state.settings.currentId, state.sentences[1].id);
  state.settings.mode = "memorized";
  reconcile(state, original.id, now);
  visitStep(state, { toggle: true }, now);
  assert.equal(original.isMemorized, false);
  assert.equal(original.memorizedAt, null);
  assert.equal(original.reviewCount, 1);
  assert.equal(state.sentences.length, 10);
  state.settings.mode = "all";
  state.settings.filter = "7";
  reconcile(state, state.sentences[3].id, now);
  const reviewed = state.settings.currentId;
  visitStep(state, { answered: true, offset: -1 }, now);
  assert.equal(studyCandidates(state, now).some(row => row.id === reviewed), false);
  assert.equal(state.settings.currentId, state.sentences[9].id);
});

test("문장 추가·수정·검색·암기 필터·정렬·정규화된 중복 확인", () => {
  const state = seeded();
  saveSentence(state.sentences, "새 문장", "A new line.");
  assert.throws(() => saveSentence(state.sentences, "새  문장", "a new LINE."), /같은/);
  const row = state.sentences.at(-1);
  saveSentence(state.sentences, "수정", "Edited.", row.id);
  assert.equal(listSentences(state.sentences, "eDItEd", "pending", "created-new")[0].id, row.id);
  assert.equal(listSentences(state.sentences, "수정", "memorized", "created-new").length, 0);
  assert.equal(listSentences(state.sentences, "", "all", "review-old")[0].korean, "전적으로 동의해요.");
  assert.equal(listSentences(state.sentences, "", "all", "review-new")[0].korean, "좋은 생각이에요.");
  assert.equal(listSentences(state.sentences, "", "all", "created-new")[0].id, row.id);
  assert.equal(listSentences(state.sentences, "", "all", "created-old").at(-1).id, row.id);
});

test("CSV/BOM/다중 행·따옴표 왕복, 오류와 중복 미리보기, 엑셀 TSV", () => {
  const state = seeded();
  const csv = "\uFEFFkorean,english\r\n내가 처리할게.,I'll take care of it.\r\n" +
    '"그가 ""안녕"" 했어요.","He said, ""hi"".\r\nThen he left."\r\n열 하나뿐\r\n' +
    '"그가 ""안녕"" 했어요.","He said, ""hi"".\r\nThen he left."\r\n"끝나지 않음';
  const rows = previewCSV(csv, state.sentences);
  assert.deepEqual(rows.map(row => row.status), ["duplicate", "valid", "error", "duplicate", "error"]);
  assert.deepEqual(rows.map(row => row.line), [2, 3, 5, 6, 8]);
  const result = previewCSV(exportCSV([rows[1]]), []);
  assert.equal(result[0].english, 'He said, "hi".\r\nThen he left.');
  assert.equal(previewCSV("한글, 쉼표\tEnglish, comma", [], true)[0].korean, "한글, 쉼표");
  assert.equal(previewCSV('""\r\n', [])[0].status, "error");
});

test("백업 병합·교체·중복 ID 충돌·검증·스키마 마이그레이션", () => {
  const state = seeded();
  const backup = structuredClone(state);
  backup.settings.theme = "dark";
  backup.sentences[0].english = "Changed translation.";
  const merged = restoreData(state, JSON.stringify(backup), "merge");
  assert.equal(merged.added, 1);
  assert.equal(merged.duplicates, 9);
  assert.equal(merged.state.settings.theme, "light");
  assert.notEqual(merged.state.sentences.at(-1).id, backup.sentences[0].id);
  assert.deepEqual(restoreData(state, JSON.stringify(backup), "replace").state, backup);
  const duplicate = { ...backup.sentences[0], id: "duplicate" };
  backup.sentences.push(duplicate);
  backup.settings.currentId = duplicate.id;
  const replaced = restoreData(state, JSON.stringify(backup), "replace");
  assert.equal(replaced.duplicates, 1);
  assert.equal(replaced.state.settings.currentId, backup.sentences[0].id);
  assert.throws(() => restoreData(state, "{}", "replace"));
  backup.sentences[0].createdAt = "2026-02-30T00:00:00Z";
  assert.throws(() => restoreData(state, JSON.stringify(backup), "replace"), /첫번째|1번째/);
  assert.throws(() => decodeState({ ...state, schemaVersion: 500 }), /버전/);
  const legacy = decodeState({ sentences: [{ id: "old", korean: "옛날", english: "Old", createdAt: state.sentences[0].createdAt }] }).state;
  assert.equal(legacy.sentences[0].reviewCount, 0);
  assert.equal(legacy.sentences[0].updatedAt, legacy.sentences[0].createdAt);
  assert.equal(legacy.schemaVersion, 1);
});

test("빈 저장본에 샘플 재삽입 금지, 손상 및 다른 탭 변경 시 덮어쓰기 방지", () => {
  const storage = memoryStorage();
  const first = createStore(storage);
  assert.equal(first.state.sentences.length, 10);
  const parallel = createStore(storage);
  first.save(freshState());
  assert.throws(() => parallel.save(seeded()), /다른 탭/);
  assert.equal(createStore(storage).state.sentences.length, 0);
  storage.setItem(STORAGE_KEY, "broken");
  const blocked = createStore(storage);
  assert.ok(blocked.warning);
  assert.throws(() => blocked.save(seeded()));
  assert.equal(storage.getItem(STORAGE_KEY), "broken");
  blocked.save(freshState(), { replace: true });
  assert.equal(createStore(storage).state.sentences.length, 0);
});
