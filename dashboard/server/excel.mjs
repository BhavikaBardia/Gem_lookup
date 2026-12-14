import { readFile } from "node:fs/promises";
import { read, SSF, utils } from "xlsx";

function cellValue({ t: type, v: value, z: format }, date1904) {
  if (type === "e") return null;
  if (type !== "n" || !format || !SSF.is_date(format)) return value ?? null;
  const date = SSF.parse_date_code(value, { date1904 });
  if (!date) return null;
  // Excel dates carry wall-clock time. The register treats that time as IST.
  const iso = new Date(Date.UTC(date.y, date.m - 1, date.d, date.H, date.M, date.S)).toISOString();
  return iso.slice(0, /[hs]/i.test(format) ? 19 : 10);
}

function cellLink(cell) {
  if (cell.l?.Target) return cell.l.Target;
  const match = cell.f?.match(/^HYPERLINK\("((?:[^"]|"")+)"\s*[,;]/i);
  return match?.[1].replaceAll('""', '"') ?? null;
}

function sheetRows(sheet, date1904) {
  const rows = new Map();
  for (const [address, cell] of Object.entries(sheet)) {
    if (address.startsWith("!")) continue;
    const value = cellValue(cell, date1904);
    const link = cellLink(cell);
    if (value === null && !link) continue;
    const { r: index, c: column } = utils.decode_cell(address);
    const row = rows.get(index) ?? { values: [], links: [] };
    row.values[column] = value;
    row.links[column] = link;
    rows.set(index, row);
  }
  return [...rows].sort(([a], [b]) => a - b)
    .map(([, { values, links }]) => ({ values: Array.from(values), links: Array.from(links) }));
}

export async function readExcelWorkbook(path) {
  const tenderTabs = ["GeM Tenders", "Tenders"];
  const relatedTabs = ["Bid Details", "Documents"];
  const workbook = read(await readFile(path), { sheets: [...tenderTabs, ...relatedTabs], cellNF: true, sheetStubs: true });
  const sheet = tenderTabs.find(name => workbook.Sheets[name]);
  if (!sheet) throw new Error('Expected a "Tenders" or "GeM Tenders" worksheet.');

  const sheets = {};
  for (const name of [sheet, ...relatedTabs]) {
    if (workbook.Sheets[name]) sheets[name] = sheetRows(workbook.Sheets[name], workbook.Workbook?.WBProps?.date1904);
  }
  return { sheet, sheets };
}
