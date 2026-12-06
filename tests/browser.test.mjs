import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { crc32, deflateRawSync } from "node:zlib";

const chrome = process.env.CHROME_PATH ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find(existsSync);
const prefix = "/my-english/";
const types = { html: "text/html", js: "application/javascript", css: "text/css", json: "application/json", png: "image/png" };

function excelFixture() {
  const relation = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const relationships = content => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${content}</Relationships>`;
  const link = (id, type, target) => `<Relationship Id="${id}" Type="${relation}/${type}" Target="${target}"/>`;
  const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const inline = (ref, value) => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const worksheet = contents => `<worksheet xmlns="${spreadsheet}"><sheetData>${contents}</sheetData></worksheet>`;
  const files = {
    "_rels/.rels": relationships(link("doc", "officeDocument", "xl/book.xml")),
    "xl/book.xml": `<workbook xmlns="${spreadsheet}" xmlns:r="${relation}"><sheets>
      <sheet name="First" sheetId="1" r:id="rId2"/><sheet name="Second" sheetId="2" r:id="rId1"/>
    </sheets></workbook>`,
    "xl/_rels/book.xml.rels": relationships(
      link("rId1", "worksheet", "worksheets/skip.xml") +
      link("rId2", "worksheet", "/xl/worksheets/cards.xml") +
      link("strings", "sharedStrings", "text.xml")),
    "xl/text.xml": `<sst xmlns="${spreadsheet}"><si><t>직접 가져온 문장</t></si>
      <si><r><t>Hello, </t></r><r><t>"Excel"!_x000D_
Next line.</t></r></si></sst>`,
    "xl/worksheets/cards.xml": worksheet(`
      <row r="2">${inline("A2", "한글")}${inline("B2", "영어")}</row>
      <row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c></row>
      <row r="4">${inline("A4", "직접 가져온 문장")}${inline("B4", 'hello, "excel"! Next line.')}</row>
      <row r="5">${inline("A5", "영어 열 누락")}</row>
      <row r="6">${inline("A6", "숫자 입력")}<c r="B6"><v>12</v></c></row>
      <row r="7">${inline("A7", "내가 처리할게.")}${inline("B7", "I'll take care of it.")}</row>
      <row r="8"><c r="A8" s="3"/><c r="B8"/></row>
      <row r="9">${inline("A9", "쉼표, 따옴표")}${inline("B9", 'Commas, "quotes".')}${inline("C9", "메모")}</row>`),
    "xl/worksheets/skip.xml": worksheet(`<row r="1">${inline("A1", "두 번째")}${inline("B1", "Second")}</row>`),
  };
  const locals = [];
  const directory = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const name = Buffer.from(path);
    const raw = Buffer.from(text);
    const compressed = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    local.copy(entry, 6, 4, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, name, compressed);
    directory.push(entry, name);
    offset += local.length + name.length + compressed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

async function until(probe, description, timeout = 9000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await probe();
    if (result) return result;
    await delay(65);
  }
  throw new Error(`시간 초과: ${description}`);
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  const pending = new Map();
  const events = new Map();
  let id = 0;
  ws.addEventListener("message", ({ data }) => {
    const response = JSON.parse(data);
    if (response.id) {
      const entry = pending.get(response.id);
      if (!entry) return;
      pending.delete(response.id);
      if (response.error) entry.reject(new Error(`${entry.method}: ${response.error.message}`));
      else entry.resolve(response.result);
    } else {
      for (const listener of events.get(response.method) ?? []) listener(response.params);
    }
  });
  return {
    close: () => ws.close(),
    on(method, fn) { events.set(method, [...(events.get(method) ?? []), fn]); },
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        pending.set(++id, { method, resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

test("Chrome: My English UI · PWA", { timeout: 100_000, skip: chrome ? false : "Chrome/Edge 없음: CHROME_PATH 설정 필요" }, async t => {
  let updated = false;
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    const path = pathname === prefix ? "index.html" : pathname.slice(prefix.length);
    if (!pathname.startsWith(prefix) || !/^(?:index\.html|manifest\.json|sw\.js|(?:css|js|icons)\/[\w.-]+)$/.test(path)) {
      response.writeHead(404).end();
      return;
    }
    try {
      let body = await readFile(new URL(`../${path}`, import.meta.url));
      if (updated && path === "sw.js") body = body.toString().replace(/const VERSION = "[^"]+"/, 'const VERSION = "browser-test-update"');
      if (updated && path === "index.html") body = body.toString().replace("<body>", '<body data-test-version="updated">');
      response.writeHead(200, { "Content-Type": types[path.split(".").at(-1)], "Cache-Control": "no-store" }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const app = `http://127.0.0.1:${server.address().port}${prefix}`;
  const base = join(tmpdir(), "opencode");
  const temp = await mkdtemp(join(existsSync(base) ? base : tmpdir(), "my-english-test-"));
  const downloads = join(temp, "downloads");
  const profile = join(temp, "chrome");
  await mkdir(downloads);
  const proc = spawn(chrome, [
    "--headless=new", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore", windowsHide: true });
  let launchError;
  proc.on("error", error => { launchError = error; });
  t.after(async () => {
    if (proc.exitCode === null && !launchError) {
      proc.kill();
      await until(() => proc.exitCode !== null || proc.signalCode !== null, "Chrome 종료", 5000);
    }
    await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
  });
  const port = await until(async () => {
    if (launchError) throw launchError;
    if (proc.exitCode !== null) throw new Error(`Chrome 종료 코드: ${proc.exitCode}`);
    return readFile(join(profile, "DevToolsActivePort"), "utf8").then(value => value.split("\n")[0], () => null);
  }, "Chrome 연결 포트");
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const cdp = await connect(targets.find(target => target.type === "page").webSocketDebuggerUrl);
  t.after(cdp.close);
  const errors = [];
  let confirmNext = true;
  let dialogs = 0;
  cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }) => errors.push(exceptionDetails.exception?.description ?? exceptionDetails.text));
  cdp.on("Page.javascriptDialogOpening", () => {
    dialogs++;
    cdp.send("Page.handleJavaScriptDialog", { accept: confirmNext }).catch(error => errors.push(error.message));
  });

  async function js(expression) {
    const result = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  const literal = JSON.stringify;
  const element = selector => `document.querySelector(${literal(selector)})`;
  const click = selector => js(`${element(selector)}.click()`);
  const text = selector => js(`${element(selector)}?.textContent`);
  const hidden = selector => js(`${element(selector)}.hidden`);
  const state = () => js('JSON.parse(localStorage.getItem("my-english"))');
  const current = async () => (await state()).settings.currentId;
  const tab = name => click(`[data-page="${name}"]`);
  const mode = name => click(`[data-mode="${name}"]`);
  const ready = () => until(() => js('Boolean(document.querySelector("#position")?.textContent || document.querySelector("#empty-study")?.hidden === false)'), "학습 렌더링");
  async function select(selector, value, event = "change") {
    await js(`{ const el = ${element(selector)}; el.value = ${literal(value)}; el.dispatchEvent(new Event(${literal(event)}, { bubbles: true })); }`);
  }
  async function upload(selector, contents, filename, type) {
    const value = Buffer.isBuffer(contents) ?
      `Uint8Array.from(atob(${literal(contents.toString("base64"))}), c => c.charCodeAt(0))` : literal(contents);
    await js(`{
      const data = new DataTransfer();
      data.items.add(new File([${value}], ${literal(filename)}, { type: ${literal(type)} }));
      const input = ${element(selector)};
      input.files = data.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }`);
  }
  async function reload() {
    await cdp.send("Page.reload");
    await until(() => js('document.readyState === "complete"').catch(() => false), "새로고침");
    await ready();
  }
  async function swipe(direction) {
    const { x, y } = await js(`(() => {
      const card = ${element("#card")};
      card.scrollIntoView({ block: "center" });
      const box = card.getBoundingClientRect();
      return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    })()`);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + 35 * direction, y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + 85 * direction, y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  async function smartphone(width = 360) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 2, mobile: true });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  }
  const waitText = (selector, wanted) => until(async () => (await text(selector))?.includes(wanted), wanted);
  async function downloaded(extension, ending) {
    return until(async () => {
      const name = (await readdir(downloads)).find(file => file.endsWith(extension));
      if (!name) return null;
      const path = join(downloads, name);
      const contents = await readFile(path, "utf8").catch(() => "");
      return contents.endsWith(ending) ? { path, contents } : null;
    }, `${extension} 다운로드 완료`);
  }
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  await smartphone();
  await cdp.send("Page.navigate", { url: app });
  await ready();

  await t.test("한글 앞면, 키보드/터치 카드, 이전·다음과 스와이프 양방향, 방문당 한 번 복습", async () => {
    assert.equal(await text("#card-text"), "내가 처리할게.");
    assert.equal(await text("#position"), "1 / 7");
    assert.equal(await text("#rate"), "30%");
    await js(`${element("#card")}.focus()`);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    assert.equal(await text("#card-text"), "I'll take care of it.");
    await click("#card");
    assert.equal(await text("#card-text"), "내가 처리할게.");
    await click("#card");
    await click("#card");
    const initial = await current();
    await click("#previous");
    assert.equal(await text("#position"), "7 / 7");
    assert.equal(await text("#card-text"), "필요하면 알려 주세요.");
    await click("#next");
    assert.equal(await current(), initial);
    const row = (await state()).sentences[0];
    assert.equal(row.reviewCount, 1);
    assert.ok(Date.now() - Date.parse(row.lastReviewedAt) < 30_000);
    await swipe(-1);
    assert.equal(await text("#position"), "2 / 7");
    assert.equal(await text("#card-text"), "시간을 좀 주세요.");
    await swipe(1);
    assert.equal(await text("#position"), "1 / 7");
    assert.equal(await text("#card-text"), "내가 처리할게.");
    assert.equal((await state()).sentences[0].reviewCount, 1);
  });

  await t.test("암기 완료·복습·다시 학습·되돌리기, 전체에서 상태 변경 후 중복 집계 방지", async () => {
    await click("#toggle-status");
    assert.equal(await text("#rate"), "40%");
    assert.equal(await text("#card-text"), "시간을 좀 주세요.");
    await click("#undo");
    assert.equal(await text("#rate"), "30%");
    await click("#toggle-status");
    await mode("memorized");
    assert.equal(await text("#position"), "1 / 4");
    assert.equal(await text("#card-status"), "암기 완료");
    await click("#card");
    await click("#toggle-status");
    assert.equal(await text("#rate"), "30%");
    assert.equal((await state()).sentences[0].isMemorized, false);
    assert.equal((await state()).sentences[0].reviewCount, 2);
    await mode("all");
    assert.match(await text("#position"), /\/ 10$/);
    const id = await current();
    const before = (await state()).sentences.find(row => row.id === id).reviewCount;
    await click("#card");
    await click("#toggle-status");
    await click("#card");
    await click("#card");
    await click("#next");
    assert.equal((await state()).sentences.find(row => row.id === id).reviewCount, before + 1);
    await click("#undo");
  });

  await t.test("3/7/30일·사용자 지정·한 번도 안 함·오래된 순, 랜덤 이전/사이클, 설정·위치 복원", async () => {
    for (const [filter, count] of [["3", 6], ["7", 5], ["30", 2]]) {
      await select("#review-filter", filter);
      assert.match(await text("#position"), new RegExp(`/ ${count}$`));
    }
    await select("#review-filter", "custom");
    await select("#custom-days", "31");
    assert.equal(await text("#position"), "1 / 2");
    await select("#review-filter", "never");
    assert.equal(await text("#position"), "1 / 1");
    assert.equal(await text("#card-text"), "생각보다 쉬웠어요.");
    await select("#review-filter", "oldest");
    assert.equal(await text("#card-text"), "전적으로 동의해요.");
    await select("#review-filter", "any");
    await tab("settings");
    await select("#order", "random");
    await select("#theme", "dark");
    await select("#font-size", "extra");
    await select("#direction", "en-ko");
    await tab("study");
    assert.equal(await js('document.querySelector("#card-text").lang'), "en");
    const visited = [];
    for (let index = 0; index < 10; index++) {
      visited.push(await current());
      await click("#next");
    }
    assert.equal(new Set(visited).size, 10);
    assert.equal(await current(), visited[0]);
    await click("#previous");
    assert.equal(await current(), visited.at(-1));
    await reload();
    assert.equal(await current(), visited.at(-1));
    assert.equal((await state()).settings.mode, "all");
    assert.equal(await js("document.documentElement.dataset.theme"), "dark");
    assert.equal(await js("document.documentElement.dataset.font"), "extra");
    assert.equal(await js('document.querySelector("#card").dataset.answer'), "false");
  });

  await t.test("추가·검색·수정·중복·특정 카드 시작·삭제 확인, 장문 및 좁은 화면", async () => {
    const long = "긴문장".repeat(135);
    await smartphone(320);
    await tab("manage");
    await click("#add");
    await select("#korean", long);
    await select("#english", "A browser test sentence.");
    await click("#editor [type=submit]");
    await waitText("#toast-message", "새 문장");
    await select("#search", "browser test", "input");
    assert.equal(await text("#list-count"), "1개 문장");
    await click("#sentences button:nth-of-type(2)");
    await select("#english", "Edited browser test.");
    await click("#editor [type=submit]");
    await waitText("#toast-message", "수정한");
    await click("#add");
    await select("#korean", long);
    await select("#english", "edited browser test.");
    await click("#editor [type=submit]");
    await waitText("#toast-message", "이미 같은");
    await click("#cancel-edit");
    await click("#sentences button:first-of-type");
    await click("#card");
    assert.equal(await text("#card-text"), long);
    const geometry = await js(`(() => {
      const card = ${element("#card")};
      const sentence = ${element("#card-text")};
      const root = document.documentElement;
      return [root.scrollWidth === root.clientWidth, sentence.scrollHeight === sentence.clientHeight,
        sentence.getBoundingClientRect().bottom < card.getBoundingClientRect().bottom,
        ${element("#next")}.getBoundingClientRect().height >= 44];
    })()`);
    assert.deepEqual(geometry, [true, true, true, true]);
    await tab("manage");
    confirmNext = false;
    await click("#sentences button:nth-of-type(3)");
    assert.equal(await text("#list-count"), "1개 문장");
    confirmNext = true;
    await click("#sentences button:nth-of-type(3)");
    assert.equal((await state()).sentences.length, 10);
    await smartphone();
    await select("#search", "", "input");
  });

  let backup;
  await t.test("CSV 미리보기·실제 다운로드 및 일괄 등록, JSON 병합·교체 확인·오류 원본 보존", async () => {
    await click(".batch summary");
    await upload("#import-file", '\uFEFFkorean,english\r\n내가 처리할게.,I\'ll take care of it.\r\n새 CSV,"Hello, ""there""."\r\n오류', "input.csv", "text/csv");
    await waitText("#import-summary", "등록 가능 1개 · 중복 제외 1개 · 오류 1개");
    assert.equal((await state()).sentences.length, 10);
    await click("#confirm-import");
    assert.equal((await state()).sentences.at(-1).english, 'Hello, "there".');
    await select("#bulk-text", "엑셀 문장\tExcel sentence.");
    await click("#preview-text");
    await click("#confirm-import");
    assert.equal((await state()).sentences.length, 12);
    await click("#export-csv");
    const csv = await downloaded(".csv", "\r\n");
    assert.match(csv.contents, /^\uFEFFkorean,english[\s\S]*새 CSV,"Hello, ""there""\."/);
    await tab("settings");
    await click("#backup");
    const json = await downloaded(".json", "\n}");
    backup = JSON.parse(json.contents);
    assert.deepEqual(backup, await state());
    await rm(json.path);
    await select("#restore-mode", "replace");
    const beforeDialogs = dialogs;
    await upload("#json-file", '{"wrong":true}', "invalid.json", "application/json");
    await waitText("#toast-message", "문장 목록이 없는");
    assert.deepEqual(await state(), backup);
    assert.equal(dialogs, beforeDialogs);
    await select("#restore-mode", "merge");
    await upload("#json-file", JSON.stringify(backup), "backup.json", "application/json");
    await waitText("#toast-message", "복원 0개 · 중복 제외 12개");
    await select("#restore-mode", "replace");
    confirmNext = false;
    await upload("#json-file", JSON.stringify({ ...backup, sentences: [] }), "empty.json", "application/json");
    await until(() => dialogs > beforeDialogs, "전체 교체 확인창");
    assert.deepEqual(await state(), backup);
    confirmNext = true;
  });

  await t.test("모든 문장 암기 후 복습, 0개/0%, 빈 저장 유지 및 JSON 전체 복원", async () => {
    const complete = structuredClone(backup);
    complete.settings.mode = "pending";
    complete.sentences.forEach(row => { row.isMemorized = true; row.memorizedAt ??= new Date().toISOString(); });
    await upload("#json-file", JSON.stringify(complete), "complete.json", "application/json");
    await waitText("#toast-message", "복원 12개");
    await tab("study");
    assert.equal(await text("#rate"), "100%");
    assert.equal(await hidden("#card-area"), true);
    await click("#empty-action");
    assert.equal(await hidden("#card-area"), false);
    assert.match(await text("#position"), /\/ 12$/);
    await tab("settings");
    await upload("#json-file", JSON.stringify({ ...backup, sentences: [] }), "empty.json", "application/json");
    await waitText("#toast-message", "복원 0개");
    await reload();
    assert.equal(await text("#rate"), "0%");
    assert.equal((await state()).sentences.length, 0);
    await click("#empty-action");
    assert.equal(await hidden("#editor"), false);
    await tab("settings");
    await select("#restore-mode", "replace");
    await upload("#json-file", JSON.stringify(backup), "backup.json", "application/json");
    await waitText("#toast-message", "복원 12개");
    assert.deepEqual(await state(), backup);
  });

  await t.test("Manifest·아이콘·Service Worker, 네트워크 차단 후 실행·관리·백업/복원", async () => {
    await until(() => js("Boolean(navigator.serviceWorker.controller)"), "Service Worker 제어");
    assert.equal(await js("navigator.serviceWorker.controller.scriptURL"), `${app}sw.js`);
    assert.equal(await js("navigator.serviceWorker.getRegistration().then(reg => reg.scope)"), app);
    const manifest = await cdp.send("Page.getAppManifest");
    assert.equal(manifest.url, `${app}manifest.json`);
    assert.equal(manifest.errors.length, 0);
    const appManifest = JSON.parse(manifest.data);
    assert.equal(appManifest.display, "standalone");
    assert.equal(new URL(appManifest.start_url, manifest.url).href, app);
    assert.equal(new URL(appManifest.scope, manifest.url).href, app);
    assert.deepEqual(await js(`Promise.all(${literal(appManifest.icons.map(icon => icon.src))}.map(async path => {
      const image = await createImageBitmap(await (await fetch(path)).blob());
      return [image.width, image.height];
    }))`), [[192, 192], [512, 512], [512, 512]]);
    assert.ok(appManifest.icons.some(icon => icon.purpose === "maskable"));
    const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
    assert.deepEqual(installabilityErrors, []);
    await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await reload();
    assert.equal(await js("navigator.onLine"), false);
    assert.equal((await state()).sentences.length, 12);
    await click("#card");
    await click("#next");
    await tab("manage");
    await click("#add");
    await select("#korean", "오프라인 예시");
    await select("#english", "Offline example.");
    await click("#editor [type=submit]");
    assert.equal((await state()).sentences.length, 13);
    await select("#search", "offline example", "input");
    await click("#sentences button:nth-of-type(2)");
    await select("#english", "Offline edited example.");
    await click("#editor [type=submit]");
    assert.equal((await state()).sentences.at(-1).english, "Offline edited example.");
    await select("#search", "offline edited", "input");
    await click("#sentences button:nth-of-type(3)");
    assert.equal((await state()).sentences.length, 12);
    await tab("settings");
    await click("#backup");
    const offlineFile = await downloaded(".json", "\n}");
    assert.deepEqual(JSON.parse(offlineFile.contents), await state());
    await select("#restore-mode", "replace");
    await upload("#json-file", JSON.stringify(backup), "offline-backup.json", "application/json");
    await waitText("#toast-message", "복원 12개");
    assert.deepEqual(await state(), backup);
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  });

  await t.test("오프라인 XLSX 미리보기·일괄 등록·재등록 중복·잘못된 파일 원본 보존", async () => {
    const existing = await state();
    const file = excelFixture();
    const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    try {
      await reload();
      assert.equal(await js("navigator.onLine"), false);
      await tab("manage");
      await click(".batch summary");
      await upload("#import-file", file, "문장.XLSX", mime);
      await waitText("#import-summary", "등록 가능 2개 · 중복 제외 2개 · 오류 2개");
      assert.match(await text("#import-rows"), /5행 · 오류/);
      assert.deepEqual(await state(), existing);
      await click("#confirm-import");
      await waitText("#toast-message", "등록 2개");
      const registered = await state();
      assert.deepEqual(registered.sentences.slice(0, -2), existing.sentences);
      assert.deepEqual(registered.settings, {
        ...existing.settings, deck: [...existing.settings.deck, ...registered.settings.deck.slice(-2)],
      });
      assert.deepEqual(registered.sentences.slice(-2).map(({ korean, english }) => [korean, english]), [
        ["직접 가져온 문장", 'Hello, "Excel"!\r\nNext line.'], ["쉼표, 따옴표", 'Commas, "quotes".'],
      ]);
      await upload("#import-file", file, "문장.XLSX", mime);
      await waitText("#import-summary", "등록 가능 0개 · 중복 제외 4개 · 오류 2개");
      assert.equal(await js(`${element("#confirm-import")}.disabled`), true);
      await upload("#import-file", Buffer.from("broken"), "broken.xlsx", mime);
      await waitText("#toast-message", "손상되었거나 지원하지 않는 Excel");
      assert.equal(await hidden("#import-preview"), true);
      assert.deepEqual(await state(), registered);
    } finally {
      await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    }
  });

  const localWorkbook = process.env.MY_ENGLISH_XLSX_TEST_PATH;
  await t.test("지정한 실제 Excel 파일을 파일 입력으로 등록", { skip: !localWorkbook }, async () => {
    await tab("manage");
    if (!(await js('document.querySelector(".batch").open'))) await click(".batch summary");
    const before = await state();
    const { root } = await cdp.send("DOM.getDocument");
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#import-file" });
    await cdp.send("DOM.setFileInputFiles", { nodeId, files: [resolve(localWorkbook)] });
    const summary = await until(() => js(
      `${element("#import-preview")}.hidden ? null : ${element("#import-summary")}.textContent`,
    ), "실제 Excel 파일 미리보기");
    const count = Number(summary.match(/등록 가능 (\d+)개/)?.[1]);
    assert.ok(count > 0);
    assert.deepEqual(await state(), before);
    await click("#confirm-import");
    await waitText("#toast-message", `등록 ${count}개`);
    const after = await state();
    assert.deepEqual(after.sentences.slice(0, before.sentences.length), before.sentences);
    assert.equal(after.sentences.length, before.sentences.length + count);
    t.diagnostic(`실제 Excel 파일: ${summary}`);
  });

  await t.test("Service Worker 업데이트 안내 및 적용, 기존 저장소·학습 위치 보존", async () => {
    const before = await state();
    updated = true;
    await js("navigator.serviceWorker.getRegistration().then(registration => registration.update()).then(() => true)");
    await until(async () => (await hidden("#update")) === false, "업데이트 안내");
    await click("#apply-update");
    await until(() => js('document.body?.dataset.testVersion === "updated"').catch(() => false), "새 앱 버전");
    await ready();
    assert.deepEqual(await state(), before);
    const names = await js("caches.keys()");
    assert.equal(names.filter(name => name.startsWith(`my-english-shell:${app}:`)).length, 1);
    assert.ok(names.some(name => name.endsWith(":browser-test-update")));
    assert.deepEqual(errors, []);
  });

  await t.test("데스크톱 화면 및 영어 읽기 API 호출·미지원 동작", async () => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    assert.equal(await js("innerWidth"), 1280);
    assert.equal(await js("document.documentElement.scrollWidth"), 1280);
    const data = await state();
    const english = data.sentences.find(row => row.id === data.settings.currentId).english;
    await js(`speechSynthesis.speak = utterance => { window.spoken = [utterance.text, utterance.lang]; }`);
    await click("#speak");
    const spoken = await js("window.spoken");
    assert.equal(spoken[0], english);
    assert.match(spoken[1], /^en\b/i);
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete window.SpeechSynthesisUtterance;" });
    await reload();
    assert.equal(await js('document.querySelector("#speak").disabled'), true);
    await click("#card");
    assert.equal(await js('document.querySelector("#card").dataset.answer'), "true");
    assert.deepEqual(errors, []);
  });
});
