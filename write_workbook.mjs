import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const runtimeModules = process.env.GEM_NODE_MODULES ??
  join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules");
const requireFromRuntime = createRequire(join(runtimeModules, "..", "package.json"));
const { SpreadsheetFile, Workbook } = await import(
  pathToFileURL(requireFromRuntime.resolve("@oai/artifact-tool")).href
);
const [input, output, previewPath] = process.argv.slice(2);
const data = JSON.parse(await readFile(input, "utf8"));

const columns = {
  Tenders: [
    ["Bid number", 24], ["GeM category", 29], ["Customer", 30], ["Items / scope", 37],
    ["Total qty", 12], ["EMD required", 17], ["EMD (INR)", 16, "#,##0.00"],
    ["RA enabled", 18], ["OEM auth required", 22], ["Bid starts (IST)", 23, "dd mmm yyyy hh:mm"],
    ["Closes (IST)", 23, "dd mmm yyyy hh:mm"],
    ["Source PDF", 28], ["Review notes", 48], ["Similar category", 36],
    ["Ministry / state", 34], ["Department", 34], ["Office", 26],
    ["Document dated", 20, "dd mmm yyyy"], ["Bid start source", 26],
    ["OEM authorization evidence", 58], ["Source pages", 58],
  ],
  Items: [
    ["Bid number", 26], ["Line item", 54], ["Quantity", 15],
    ["PDF page", 13], ["Source PDF", 32], ["Unit", 12],
  ],
  Delivery: [
    ["Bid number", 26], ["Delivery address", 60], ["Quantity", 15], ["Delivery days", 17],
    ["Reporting officer", 23], ["PDF page", 13], ["Source PDF", 32],
  ],
  "Bid Details": [
    ["Bid number", 26], ["Opens (IST)", 23, "dd mmm yyyy hh:mm"], ["Offer validity (days)", 23],
    ["Bid type", 23], ["Evaluation method", 31], ["ePBG required", 19], ["ePBG (%)", 14],
    ["Inspection required", 23], ["Payment days", 17], ["Payment terms", 57],
    ["Seller documents", 42], ["MSE relaxation", 20], ["Startup relaxation", 21],
    ["MSE purchase preference", 27], ["MII purchase preference", 27],
    ["Auto-extension days", 23], ["Auto-extension limit", 23], ["Bids to stop extension", 25],
    ["Source PDF", 32], ["Source pages", 64],
  ],
  Documents: [
    ["Bid number", 26], ["Type", 20], ["Document / reference", 43], ["PDF page", 13],
    ["Link", 30], ["Notes", 50],
  ],
  Review: [["Bid number", 26], ["Check", 60], ["Source", 36]],
};

const workbook = Workbook.create();
const quote = value => '"' + value.replaceAll('"', '""') + '"';
const literalText = value => value.startsWith("=") ? "'" + value : value;
const isLink = value => value && typeof value === "object" && typeof value.link === "string";

for (const [name, specs] of Object.entries(columns)) {
  const sheet = workbook.worksheets.add(name);
  sheet.showGridLines = false;
  const rows = data[name];
  const columnCount = specs.length;
  const rowCount = Math.max(2, rows.length + 1);
  const values = rows.map(row => row.map((value, column) => {
    if (isLink(value)) return literalText(value.label);
    if (typeof value !== "string") return value ?? null;
    if (specs[column][2]?.startsWith("dd")) {
      const utc = value.length === 10 ? value + "T00:00:00Z" : value + "Z";
      return Date.parse(utc) / 86_400_000 + 25_569;
    }
    return literalText(value);
  }));

  const all = sheet.getRangeByIndexes(0, 0, rowCount, columnCount);
  all.format.font = { name: "Helvetica Neue", size: 10, color: "#243546" };
  all.format.verticalAlignment = "center";
  const header = sheet.getRangeByIndexes(0, 0, 1, columnCount);
  header.values = [specs.map(([label]) => label)];
  header.format.rowHeight = 31;
  const body = sheet.getRangeByIndexes(1, 0, rowCount - 1, columnCount);
  body.format.wrapText = true;
  body.format.rowHeight = name === "Bid Details" ? 63 : name === "Delivery" ? 48 : 33;
  if (values.length) {
    sheet.getRangeByIndexes(1, 0, values.length, columnCount).values = values;
  }
  const table = sheet.tables.add(all, true, name.replaceAll(" ", "") + "Table");
  table.style = "TableStyleMedium2";
  table.showFilterButton = true;
  header.format.fill = "#243F5A";
  header.format.font = { name: "Helvetica Neue", color: "#FFFFFF", bold: true, size: 10 };
  sheet.freezePanes.freezeRows(1);
  specs.forEach(([label, width, format], column) => {
    sheet.getRangeByIndexes(0, column, rowCount, 1).format.columnWidth = width;
    const content = sheet.getRangeByIndexes(1, column, rowCount - 1, 1);
    if (format) content.setNumberFormat(format);
    if (format || label.endsWith("days") || label.endsWith("(days)") ||
        ["Total qty", "Quantity", "PDF page", "EMD required", "RA enabled"].includes(label)) {
      content.format.horizontalAlignment = "center";
    }
  });

  rows.forEach((row, index) => row.forEach((value, column) => {
    if (typeof value === "string" && value.length === 10 && specs[column][2]?.includes("hh:mm")) {
      sheet.getCell(index + 1, column).setNumberFormat("dd mmm yyyy");
    }
    if (!isLink(value)) return;
    const cell = sheet.getCell(index + 1, column);
    cell.formulas = [[`=HYPERLINK(${quote(value.link)},${quote(value.label)})`]];
    cell.format.font = { name: "Helvetica Neue", color: "#185B89", underline: "single", size: 10 };
  }));
}

const result = await SpreadsheetFile.exportXlsx(workbook);
await result.save(output);
if (previewPath) {
  const preview = await workbook.render({ sheetName: "Tenders", range: "A1:K6", format: "png" });
  await writeFile(previewPath, new Uint8Array(await preview.arrayBuffer()));
}
