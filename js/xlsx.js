const MAX_BYTES = 32 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

// XLSX is a ZIP package. Its central directory also covers files written with
// data descriptors, whose local headers do not contain the compressed sizes.
function openArchive(buffer) {
  const data = new DataView(buffer);
  const entries = new Map();
  const badArchive = () => new Error("손상되었거나 지원하지 않는 Excel 파일입니다.");
  let end = data.byteLength - 22;
  const earliest = Math.max(0, end - 65535);
  while (end >= earliest && (data.getUint32(end, true) !== 0x06054b50 ||
      end + 22 + data.getUint16(end + 20, true) !== data.byteLength)) end--;
  if (end < earliest || data.getUint32(end + 4, true) !== 0) throw badArchive();
  const count = data.getUint16(end + 10, true);
  let offset = data.getUint32(end + 16, true);
  const directoryStart = offset;
  const directoryEnd = offset + data.getUint32(end + 12, true);
  if (directoryEnd > end || count !== data.getUint16(end + 8, true)) throw badArchive();

  for (let index = 0; index < count; index++) {
    if (offset + 46 > directoryEnd || data.getUint32(offset, true) !== 0x02014b50) throw badArchive();
    const nameLength = data.getUint16(offset + 28, true);
    const next = offset + 46 + nameLength + data.getUint16(offset + 30, true) + data.getUint16(offset + 32, true);
    if (next > directoryEnd) throw badArchive();
    const name = utf8.decode(new Uint8Array(buffer, offset + 46, nameLength));
    entries.set(name, {
      flags: data.getUint16(offset + 8, true),
      method: data.getUint16(offset + 10, true),
      compressed: data.getUint32(offset + 20, true),
      size: data.getUint32(offset + 24, true),
      local: data.getUint32(offset + 42, true),
    });
    offset = next;
  }

  return async path => {
    const entry = entries.get(path);
    if (!entry) throw badArchive();
    const { flags, method, compressed, size, local } = entry;
    if (size > MAX_BYTES) throw new Error("Excel 시트가 너무 큽니다. 시트를 나누어 가져오세요.");
    if (flags & 1 || local + 30 > directoryStart || data.getUint32(local, true) !== 0x04034b50) throw badArchive();
    const start = local + 30 + data.getUint16(local + 26, true) + data.getUint16(local + 28, true);
    if (start + compressed > directoryStart) throw badArchive();
    const bytes = new Uint8Array(buffer, start, compressed);
    if (method === 0 && compressed === size) return bytes;
    if (method !== 8) throw badArchive();

    let decompressor;
    try {
      decompressor = new DecompressionStream("deflate-raw");
    } catch {
      throw new Error("이 브라우저에서는 Excel 파일을 열 수 없습니다. Chrome을 업데이트하거나 CSV를 사용하세요.");
    }
    const reader = new Blob([bytes]).stream().pipeThrough(decompressor).getReader();
    const result = new Uint8Array(size);
    let written = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (written + value.byteLength > size) throw badArchive();
        result.set(value, written);
        written += value.byteLength;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (written !== size) throw badArchive();
    return result;
  };
}

const descendants = (node, name) => Array.from(node.getElementsByTagNameNS("*", name));
const child = (node, name) => Array.from(node?.children ?? []).find(element => element.localName === name);

function partPath(parent, relation) {
  const target = relation?.getAttribute("Target");
  if (!target || relation.getAttribute("TargetMode") === "External") throw new Error("Excel 내부 파일 경로가 잘못되었습니다.");
  const base = "https://xlsx.invalid/";
  const url = new URL(target, new URL(parent, base));
  if (url.origin !== new URL(base).origin || url.search || url.hash) throw new Error("Excel 내부 파일 경로가 잘못되었습니다.");
  return decodeURIComponent(url.pathname.slice(1));
}

function stringsIn(node) {
  return Array.from(node?.children ?? [], element => {
    if (element.localName === "t") return element.textContent;
    if (element.localName === "r") return child(element, "t")?.textContent ?? "";
    return "";
  }).join("").replace(/_x([\da-f]{4})_/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function cellText(cell, shared) {
  if (child(cell, "f")) return null;
  const type = cell.getAttribute("t");
  if (type === "inlineStr") return stringsIn(child(cell, "is"));
  const value = child(cell, "v")?.textContent ?? "";
  if (!value) return "";
  if (type === "s") return /^\d+$/.test(value) ? shared[Number(value)] ?? null : null;
  return type === "str" ? value : null;
}

export async function readXLSX(file) {
  if (file.size > MAX_BYTES) throw new Error("32MB 이하의 Excel 파일을 선택하세요.");
  try {
    const readPart = openArchive(await file.arrayBuffer());
    async function xml(path) {
      const text = utf8.decode(await readPart(path));
      if (/<!DOCTYPE/i.test(text)) throw new Error("지원하지 않는 Excel 문서 형식입니다.");
      const doc = new DOMParser().parseFromString(text, "application/xml");
      if (descendants(doc, "parsererror").length) throw new Error("Excel 문서 내용이 손상되었습니다.");
      return doc;
    }

    const root = descendants(await xml("_rels/.rels"), "Relationship");
    const hasType = (relation, type) => relation?.getAttribute("Type")?.endsWith(`/${type}`);
    const workbook = partPath("", root.find(relation => hasType(relation, "officeDocument")));
    const slash = workbook.lastIndexOf("/") + 1;
    const links = descendants(await xml(`${workbook.slice(0, slash)}_rels/${workbook.slice(slash)}.rels`), "Relationship");
    const byId = new Map(links.map(relation => [relation.getAttribute("Id"), relation]));
    const firstSheet = descendants(await xml(workbook), "sheet").map(sheet => {
      const relationId = Array.from(sheet.attributes).find(attr => attr.localName === "id" && attr.namespaceURI)?.value;
      return byId.get(relationId);
    }).find(relation => hasType(relation, "worksheet"));
    if (!firstSheet) throw new Error("Excel 파일에 읽을 수 있는 워크시트가 없습니다.");
    const sheet = await xml(partPath(workbook, firstSheet));
    const sharedLink = links.find(relation => hasType(relation, "sharedStrings"));
    const shared = sharedLink ? descendants(await xml(partPath(workbook, sharedLink)), "si").map(stringsIn) : [];

    const result = [];
    let line = 0;
    for (const row of child(sheet.documentElement, "sheetData")?.children ?? []) {
      if (row.localName !== "row") continue;
      line = Number(row.getAttribute("r")) || line + 1;
      const fields = ["", ""];
      let column = 0;
      for (const cell of row.children) {
        if (cell.localName !== "c") continue;
        const letters = /^[A-Z]+/i.exec(cell.getAttribute("r") ?? "")?.[0].toUpperCase();
        if (letters) column = [...letters].reduce((index, letter) => 26 * index + letter.charCodeAt(0) - 64, 0) - 1;
        if (column < 2) fields[column] = cellText(cell, shared);
        column++;
      }
      if (fields.every(value => value !== null && !value.trim())) continue;
      const message = fields.includes(null) ? "A열과 B열에 수식이나 숫자가 아닌 문장 텍스트를 입력하세요." : undefined;
      result.push({ fields, line, message });
    }
    return result;
  } catch (error) {
    if (!(error instanceof Error) || error instanceof RangeError || error instanceof TypeError) {
      throw new Error("손상되었거나 지원하지 않는 Excel 파일입니다.");
    }
    throw error;
  }
}
