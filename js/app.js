import { createStore, newSentence, STORAGE_KEY, validDays } from "./storage.js";
import { statistics, studyCandidates } from "./review.js";
import { changeStudySetting, reconcile, visitStep } from "./study.js";
import { exportCSV, listSentences, previewCSV, previewRows, saveSentence } from "./manager.js";
import { download, readUtf8, restoreData } from "./backup.js";
import { setupPWA } from "./pwa.js";
import { readXLSX } from "./xlsx.js";

const $ = id => document.getElementById(id);
const store = createStore({
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
});
const modeButtons = [...document.querySelectorAll("[data-mode]")];
const tabs = [...document.querySelectorAll("[data-page]")];
const settingsControls = { direction: "direction", order: "order", theme: "theme", "font-size": "fontSize" };
const canSpeak = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
let page = "study";
let faceUp = false;
let answered = false;
let counted = false;
let editing = null;
let undoStatus = null;
let toastTimer;
let importPreview = null;
let importRequest = 0;

function toast(message, undo = null) {
  clearTimeout(toastTimer);
  undoStatus = undo;
  $("toast").hidden = false;
  $("toast-message").textContent = message;
  $("undo").hidden = !undo;
  if (!undo) toastTimer = setTimeout(closeToast, 5500);
}

function closeToast() {
  clearTimeout(toastTimer);
  $("toast").hidden = true;
  undoStatus = null;
}

function resetVisit() {
  faceUp = false;
  answered = false;
  counted = false;
}

function commit(edit, { replace = false, reset = false } = {}) {
  try {
    const previousId = store.state.settings.currentId;
    const state = structuredClone(store.state);
    const result = edit(state) ?? state;
    reconcile(result);
    if (replace || JSON.stringify(result) !== JSON.stringify(store.state)) store.save(result, { replace });
    if (reset || previousId !== result.settings.currentId) resetVisit();
    render();
    return true;
  } catch (error) {
    toast(error.message || "데이터를 저장하지 못했습니다.");
    return false;
  }
}

function showPage(next, focus = true) {
  if (page !== next) resetVisit();
  page = next;
  for (const tab of tabs) {
    const active = tab.dataset.page === next;
    $(tab.dataset.page).hidden = !active;
    if (active) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  render();
  window.scrollTo(0, 0);
  if (focus) $(`${next}-heading`).focus({ preventScroll: true });
}

function currentSentence() {
  return store.state.sentences.find(row => row.id === store.state.settings.currentId);
}

function renderFace() {
  const sentence = currentSentence();
  if (!sentence) return;
  const english = (store.state.settings.direction === "en-ko") !== faceUp;
  $("card").dataset.answer = String(faceUp);
  $("card-label").textContent = `${faceUp ? "정답" : "단서"} · ${english ? "영어" : "한글"}`;
  $("card-text").textContent = english ? sentence.english : sentence.korean;
  $("card-text").lang = english ? "en" : "ko";
  $("flip-hint").textContent = faceUp ? "다시 눌러 단서 보기" : "눌러서 정답 보기";
}

function renderStudy() {
  const { settings, sentences } = store.state;
  const stats = statistics(sentences);
  $("rate").textContent = `${stats.rate}%`;
  $("progress").value = stats.rate;
  $("counts").textContent = `전체 ${stats.total} · 미암기 ${stats.pending} · 완료 ${stats.memorized}`;
  $("review-counts").replaceChildren(...[
    ...[3, 7, 30].map((days, index) => `${days}일 이상 미복습 ${stats.overdue[index]}개`),
    `복습 이력 없음 ${stats.never}개`,
  ].map(label => Object.assign(document.createElement("span"), { textContent: label })));
  for (const button of modeButtons) button.setAttribute("aria-pressed", String(button.dataset.mode === settings.mode));
  $("review-filter").value = settings.filter;
  $("custom-filter").hidden = settings.filter !== "custom";
  $("custom-days").value = settings.customDays;

  const candidates = studyCandidates(store.state).map(row => row.id);
  const ids = settings.order === "random" && settings.filter !== "oldest" ? settings.deck : candidates;
  const position = ids.indexOf(settings.currentId);
  const sentence = position < 0 ? null : currentSentence();
  const hadCardFocus = $("card-area").contains(document.activeElement);
  $("card-area").hidden = !sentence;
  $("empty-study").hidden = Boolean(sentence);
  if (!sentence) {
    const [message, action] = emptyStudyCopy(stats, settings);
    $("empty-message").textContent = message;
    $("empty-action").textContent = action;
    if (hadCardFocus && page === "study") $("empty-action").focus();
    return;
  }
  $("position").textContent = `${position + 1} / ${ids.length}`;
  $("card-status").textContent = sentence.isMemorized ? "암기 완료" : "";
  const statusButton = $("toggle-status");
  statusButton.querySelector("span").textContent = sentence.isMemorized ? "다시 학습하기" : "암기 완료";
  statusButton.classList.toggle("success", !sentence.isMemorized);
  $("speak").disabled = !canSpeak;
  $("speak").title = canSpeak ? "영어 문장 듣기" : "이 브라우저는 영어 음성을 지원하지 않습니다.";
  renderFace();
}

function emptyStudyCopy(stats, settings) {
  if (!stats.total) return ["첫 영어 문장을 등록하고 학습을 시작하세요.", "문장 추가"];
  if (settings.filter !== "any") return ["선택한 복습 필터에 해당하는 문장이 없어요.", "복습 필터 해제"];
  if (settings.mode === "pending") return ["모든 문장을 암기했어요. 완료한 문장을 다시 복습해 보세요.", "암기 완료 복습"];
  return ["아직 암기 완료한 문장이 없어요.", "미암기 학습"];
}

function render() {
  const { settings } = store.state;
  document.documentElement.dataset.theme = settings.theme;
  document.documentElement.dataset.font = settings.fontSize;
  document.querySelector('meta[name="theme-color"]').content = settings.theme === "dark" ? "#101729" : "#f4f6fb";
  $("storage-warning").textContent = store.warning;
  $("storage-warning").hidden = !store.warning;
  if (page === "study") renderStudy();
  if (page === "manage") renderList();
  if (page === "settings") {
    for (const [id, key] of Object.entries(settingsControls)) $(id).value = settings[key];
    $("backup").disabled = Boolean(store.warning);
  }
}

function setStudy(key, value) {
  commit(state => { changeStudySetting(state, key, value); }, { reset: true });
}

function move(offset, toggle = false) {
  const previous = currentSentence()?.id;
  if (!previous) return;
  const record = answered && !counted;
  let undo;
  if (!commit(state => { undo = visitStep(state, { offset, answered: record, toggle }); }, { reset: !toggle })) return;
  if (toggle && previous === currentSentence()?.id && record) counted = true;
  if (undo) toast(undo.isMemorized ? "미암기 상태로 옮겼어요." : "암기 완료로 표시했어요.", undo);
}

function startAt(id) {
  if (commit(state => {
    if (!studyCandidates(state).some(row => row.id === id)) {
      if (!studyCandidates({ ...state, settings: { ...state.settings, filter: "any" } }).some(row => row.id === id)) {
        changeStudySetting(state, "mode", "all");
      }
      if (!studyCandidates(state).some(row => row.id === id)) changeStudySetting(state, "filter", "any");
    }
    state.settings.currentId = id;
  }, { reset: true })) showPage("study");
}

function showEditor(id = null) {
  const row = store.state.sentences.find(sentence => sentence.id === id);
  editing = row?.id ?? null;
  $("editor-title").textContent = editing ? "문장 수정" : "문장 추가";
  $("korean").value = row?.korean ?? "";
  $("english").value = row?.english ?? "";
  $("editor").hidden = false;
  $("korean").focus();
}

function listButton(label, action, className = "") {
  const button = document.createElement("button");
  button.textContent = label;
  button.className = className;
  button.addEventListener("click", action);
  return button;
}

function renderList() {
  const rows = listSentences(store.state.sentences, $("search").value, $("list-state").value, $("list-sort").value);
  $("list-count").textContent = rows.length ? `${rows.length}개 문장` :
    store.state.sentences.length ? "검색 또는 필터에 해당하는 문장이 없어요." : "등록한 문장이 없어요. 문장 추가로 시작하세요.";
  const formatted = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium" });
  $("sentences").replaceChildren(...rows.map(row => {
    const item = document.createElement("li");
    const korean = document.createElement("p");
    const english = document.createElement("p");
    const meta = document.createElement("p");
    const actions = document.createElement("div");
    korean.textContent = row.korean;
    english.textContent = row.english;
    english.lang = "en";
    meta.className = "muted";
    const reviewed = row.lastReviewedAt ? formatted.format(new Date(row.lastReviewedAt)) : "없음";
    meta.textContent = `${row.isMemorized ? "암기 완료" : "미암기"} · 등록 ${formatted.format(new Date(row.createdAt))} · 복습 ${reviewed} · ${row.reviewCount}회`;
    actions.className = "actions";
    actions.append(
      listButton("이 문장 학습", () => startAt(row.id)),
      listButton("수정", () => showEditor(row.id)),
      listButton("삭제", () => {
        if (!confirm(`이 문장을 삭제할까요?\n\n${row.korean}`)) return;
        if (commit(state => { state.sentences = state.sentences.filter(sentence => sentence.id !== row.id); })) {
          if (editing === row.id) $("editor").hidden = true;
          $("search").focus();
          toast("문장을 삭제했어요.");
        }
      }, "danger"),
    );
    item.append(korean, english, meta, actions);
    return item;
  }));
}

function importReport(rows) {
  return ["valid", "duplicate", "error"].map(status => rows.filter(row => row.status === status).length);
}

function showImport(preview) {
  importPreview = preview;
  const rows = preview(store.state.sentences);
  const [valid, duplicates, errors] = importReport(rows);
  $("import-summary").textContent = `등록 가능 ${valid}개 · 중복 제외 ${duplicates}개 · 오류 ${errors}개` +
    (!rows.length ? " · 가져올 문장이 없어요." : "") +
    (rows.length > 12 ? " · 처음 12개 행 표시" : "");
  $("import-rows").replaceChildren(...rows.slice(0, 12).map(row => {
    const item = document.createElement("li");
    const label = { valid: "등록 가능", duplicate: "중복", error: "오류" }[row.status];
    item.textContent = `${row.line}행 · ${label}: ${row.message ?? `${row.korean} / ${row.english}`}`;
    return item;
  }));
  $("confirm-import").disabled = !valid;
  $("import-preview").hidden = false;
}

function closeImport() {
  importPreview = null;
  $("import-preview").hidden = true;
}

for (const tab of tabs) tab.addEventListener("click", () => showPage(tab.dataset.page));
for (const button of modeButtons) button.addEventListener("click", () => setStudy("mode", button.dataset.mode));
$("review-filter").addEventListener("change", event => setStudy("filter", event.target.value));
$("custom-days").addEventListener("change", event => {
  const value = event.target.valueAsNumber;
  if (!validDays(value)) {
    event.target.reportValidity();
    return;
  }
  setStudy("customDays", value);
});
$("empty-action").addEventListener("click", () => {
  const { settings, sentences } = store.state;
  if (!sentences.length) {
    showPage("manage");
    showEditor();
  } else if (settings.filter !== "any") setStudy("filter", "any");
  else setStudy("mode", settings.mode === "pending" ? "memorized" : "pending");
  if (page === "study" && !$("card-area").hidden) $("card").focus();
});

let gesture = null;
let swiped = false;
$("card").addEventListener("pointerdown", event => {
  if (!event.isPrimary || event.button !== 0) return;
  swiped = false;
  gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
});
$("card").addEventListener("pointercancel", () => { gesture = null; });
$("card").addEventListener("pointerup", event => {
  if (gesture?.id !== event.pointerId) return;
  const x = event.clientX - gesture.x;
  const y = event.clientY - gesture.y;
  gesture = null;
  if (Math.abs(x) < 45 || Math.abs(x) < 1.4 * Math.abs(y)) return;
  swiped = true;
  move(x < 0 ? 1 : -1);
});
$("card").addEventListener("click", event => {
  if (swiped && event.detail !== 0) return;
  faceUp = !faceUp;
  answered ||= faceUp;
  renderFace();
});
$("card").addEventListener("keydown", event => {
  if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
  event.preventDefault();
  move(event.key === "ArrowLeft" ? -1 : 1);
});
$("previous").addEventListener("click", () => move(-1));
$("next").addEventListener("click", () => move(1));
$("toggle-status").addEventListener("click", () => move(1, true));
$("speak").addEventListener("click", () => {
  const sentence = currentSentence();
  if (!canSpeak || !sentence) return;
  const speech = new SpeechSynthesisUtterance(sentence.english);
  const voices = speechSynthesis.getVoices();
  const english = voices.filter(voice => /^en(?:-|_|$)/i.test(voice.lang));
  speech.voice = english.find(voice => voice.localService) ?? english[0] ?? null;
  speech.lang = speech.voice?.lang ?? "en-US";
  speech.onerror = event => {
    if (!["canceled", "interrupted"].includes(event.error)) toast("영어 음성을 재생할 수 없어요. 기기의 음성 설정을 확인하세요.");
  };
  speechSynthesis.cancel();
  speechSynthesis.speak(speech);
});
$("undo").addEventListener("click", () => {
  const undo = undoStatus;
  if (!undo) return;
  if (commit(state => {
    const row = state.sentences.find(sentence => sentence.id === undo.id);
    if (!row) throw new Error("상태를 되돌릴 문장이 없습니다.");
    Object.assign(row, { isMemorized: undo.isMemorized, memorizedAt: undo.memorizedAt });
    if (studyCandidates(state).some(candidate => candidate.id === undo.id)) state.settings.currentId = undo.id;
  })) {
    if (page === "study" && !$("card-area").hidden) $("card").focus();
    toast("암기 상태를 되돌렸어요.");
  }
});
$("dismiss").addEventListener("click", closeToast);

$("add").addEventListener("click", () => showEditor());
$("cancel-edit").addEventListener("click", () => {
  $("editor").hidden = true;
  $("add").focus();
});
$("editor").addEventListener("submit", event => {
  event.preventDefault();
  if (commit(state => { saveSentence(state.sentences, $("korean").value, $("english").value, editing); })) {
    $("editor").hidden = true;
    $("add").focus();
    toast(editing ? "수정한 문장을 저장했어요." : "새 문장을 저장했어요.");
  }
});
for (const id of ["search", "list-state", "list-sort"]) $(id).addEventListener("input", renderList);
$("preview-text").addEventListener("click", () => {
  importRequest++;
  const text = $("bulk-text").value;
  showImport(existing => previewCSV(text, existing, true));
});
$("pick-import").addEventListener("click", () => $("import-file").click());
$("import-file").addEventListener("change", async event => {
  const input = event.target;
  const file = input.files[0];
  input.value = "";
  if (!file) return;
  const request = ++importRequest;
  closeImport();
  try {
    if (/\.xlsx$/i.test(file.name)) {
      const rows = await readXLSX(file);
      if (request === importRequest) showImport(existing => previewRows(rows, existing, true));
    } else if (/\.csv$/i.test(file.name)) {
      const text = await readUtf8(file);
      if (request === importRequest) showImport(existing => previewCSV(text, existing));
    } else {
      throw new Error("Excel(.xlsx) 또는 CSV(.csv) 파일을 선택하세요.");
    }
  } catch (error) {
    if (request === importRequest) toast(error.message);
  }
});
$("cancel-import").addEventListener("click", () => {
  importRequest++;
  closeImport();
  $("preview-text").focus();
});
$("confirm-import").addEventListener("click", () => {
  if (!importPreview) return;
  const rows = importPreview(store.state.sentences);
  const [valid, duplicates, errors] = importReport(rows);
  if (commit(state => {
    for (const row of rows) {
      if (row.status === "valid") state.sentences.push(newSentence(row.korean, row.english));
    }
  })) {
    closeImport();
    $("preview-text").focus();
    toast(`등록 ${valid}개 · 중복 제외 ${duplicates}개 · 오류 ${errors}개`);
  }
});
$("export-csv").addEventListener("click", () => download(exportCSV(store.state.sentences), "csv", "text/csv;charset=utf-8"));

for (const [id, key] of Object.entries(settingsControls)) {
  $(id).addEventListener("change", event => {
    if (key === "direction" || key === "order") setStudy(key, event.target.value);
    else commit(state => { state.settings[key] = event.target.value; });
  });
}
$("backup").addEventListener("click", () => download(JSON.stringify(store.state, null, 2), "json", "application/json"));
$("restore").addEventListener("click", () => $("json-file").click());
$("json-file").addEventListener("change", async event => {
  const input = event.target;
  const file = input.files[0];
  input.value = "";
  if (!file) return;
  const mode = $("restore-mode").value;
  try {
    const text = await readUtf8(file);
    const restored = restoreData(store.state, text, mode);
    if (mode === "replace" && !confirm(`현재 문장과 설정을 백업 문장 ${restored.added}개 및 백업 설정으로 전체 교체할까요?`)) return;
    if (commit(() => restored.state, { replace: mode === "replace", reset: true })) {
      importRequest++;
      closeImport();
      $("editor").hidden = true;
      toast(`복원 ${restored.added}개 · 중복 제외 ${restored.duplicates}개`);
    }
  } catch (error) {
    toast(error.message);
  }
});

function syncDeck() {
  if (!store.warning) commit(() => {});
  else render();
}

syncDeck();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && page === "study") syncDeck();
});
window.addEventListener("storage", event => {
  if (event.key === STORAGE_KEY || event.key === null) toast("다른 탭에서 데이터가 변경되었습니다. 새로고침하면 반영됩니다.");
});
setupPWA($, toast);
