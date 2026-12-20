const GEM_API = {
  register: "GeM Tenders",
  changes: "GeM Dashboard Changes",
  deleted: "GeM Deleted Tenders",
  favorites: "GeM Favorites",
  assignments: "GeM Assignments",
  assignees: ["Mukesh", "Arham"],
  marker: "Deleted in dashboard",
  favoriteMarker: "Favorite in dashboard",
  changesHeader: ["Bid number", "Created in dashboard", "Fields (JSON)"],
  deletedHeader: ["Bid number", "Deleted", "Deleted at (UTC)"],
  favoriteHeader: ["Bid number", "Favorite"],
  assignmentHeader: ["Bid number", "Assignee"],
  fields: [
    "Category", "Department Name", "Address", "Closing (IST)", "EMD required", "ePBG required",
    "Organisation Name", "State Name", "Customer", "Item / scope", "Quantity", "EMD (INR)", "ePBG (%)",
    "RA enabled", "OEM authorization", "Bid start (IST)", "Start date source", "OEM evidence", "Main PDF",
    "Links found", "Review", "Specification document",
  ],
  dates: ["Bid start (IST)", "Closing (IST)"],
  numbers: ["Quantity", "EMD (INR)", "ePBG (%)"],
};

function doPost(event) {
  const raw = event && event.postData && event.postData.contents;
  if (!raw || raw.length > 50000) return gemApiJson_({ ok: false, code: "BAD_REQUEST" });
  let request;
  try {
    request = JSON.parse(raw);
  } catch {
    return gemApiJson_({ ok: false, code: "BAD_REQUEST" });
  }
  const properties = PropertiesService.getScriptProperties();
  const secret = properties.getProperty("GEM_APPS_SCRIPT_TOKEN");
  if (!secret || secret.length < 32 || !gemApiTokenMatches_(request && request.token, secret)) {
    return gemApiJson_({ ok: false, code: "UNAUTHORIZED" });
  }
  const action = request.action;
  if (!["create", "read", "update", "delete", "favorites", "assign"].includes(action)) return gemApiJson_({ ok: false, code: "BAD_REQUEST" });
  const id = gemApiBid_(request.id);
  if ((id || !["read", "favorites"].includes(action)) && !gemApiValidBid_(id)) {
    return gemApiJson_({ ok: false, code: "INVALID_BID" });
  }
  if (action === "favorites" && (id ? typeof request.saved !== "boolean" : request.saved !== undefined)) {
    return gemApiJson_({ ok: false, code: "BAD_REQUEST" });
  }
  if (action === "assign" && request.assignee !== "" && !GEM_API.assignees.includes(request.assignee)) {
    return gemApiJson_({ ok: false, code: "INVALID_ASSIGNEE" });
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return gemApiJson_({ ok: false, code: "BUSY" });
  try {
    const spreadsheetId = properties.getProperty("GEM_SPREADSHEET_ID");
    if (!spreadsheetId) return gemApiJson_({ ok: false, code: "NOT_CONFIGURED" });
    if (request.spreadsheetId && request.spreadsheetId !== spreadsheetId) return gemApiJson_({ ok: false, code: "WRONG_REGISTER" });
    const book = SpreadsheetApp.openById(spreadsheetId);
    const register = book.getSheetByName(GEM_API.register);
    if (!register || register.getLastColumn() < 1) return gemApiJson_({ ok: false, code: "REGISTER_MISSING" });
    if (request.sheetGid != null && request.sheetGid !== register.getSheetId()) return gemApiJson_({ ok: false, code: "WRONG_REGISTER" });
    if (action === "favorites") {
      const header = register.getRange(1, 1, 1, register.getLastColumn()).getValues()[0];
      if (!header.includes("Bid number")) return gemApiJson_({ ok: false, code: "REGISTER_MISSING" });
      const favorites = gemApiFavorites_(book, register, header, id, request.saved, request.seed);
      if (!favorites) return gemApiJson_({ ok: true, needsSeed: true });
      SpreadsheetApp.flush();
      return gemApiJson_({ ok: true, favorites });
    }
    const range = register.getRange(1, 1, Math.max(1, register.getLastRow()), register.getLastColumn());
    const [header, ...rows] = range.getValues();
    const bidColumn = header.indexOf("Bid number");
    if (bidColumn === -1) return gemApiJson_({ ok: false, code: "REGISTER_MISSING" });
    const rowIndex = rows.findIndex(row => gemApiBid_(row[bidColumn]) === id);
    const deleted = gemApiDeleted_(book);
    const legacyDeleted = header.indexOf("Deleted");
    if (legacyDeleted !== -1) {
      for (const row of rows) if (gemApiIsDeleted_(row[legacyDeleted])) deleted.add(gemApiBid_(row[bidColumn]));
    }

    if (action === "read") {
      if (id && rowIndex === -1) return gemApiJson_({ ok: false, code: "NOT_FOUND" });
      const formats = range.getNumberFormats();
      const formulas = range.getFormulas();
      const richText = range.getRichTextValues();
      const timeZone = book.getSpreadsheetTimeZone();
      const results = rows.flatMap((row, index) => {
        if (!gemApiBid_(row[bidColumn]) || (id && index !== rowIndex)) return [];
        const sheetRow = index + 1;
        return [{
          values: row.map((value, column) => gemApiReadValue_(value, formats[sheetRow][column], timeZone)),
          links: row.map((value, column) => gemApiReadLink_(formulas[sheetRow][column], richText[sheetRow][column])),
        }];
      });
      const { rows: entries } = gemApiTab_(book, GEM_API.assignments, GEM_API.assignmentHeader);
      const assignments = Object.fromEntries([...entries].reverse().map(([bid, value]) => {
        const assignee = String(value).trim();
        return [gemApiBid_(bid), GEM_API.assignees.includes(assignee) ? assignee : ""];
      }).filter(([bid]) => gemApiValidBid_(bid)));
      return gemApiJson_({ ok: true, rows: [{ values: header }, ...results], deleted: [...deleted], assignments, assignees: GEM_API.assignees });
    }

    if (action === "assign") {
      if (rowIndex === -1 || deleted.has(id)) return gemApiJson_({ ok: false, code: "NOT_FOUND" });
      const { tab, rows: entries } = gemApiTab_(book, GEM_API.assignments, GEM_API.assignmentHeader, Boolean(request.assignee));
      const entry = entries.findIndex(row => gemApiBid_(row[0]) === id);
      if (entry !== -1) tab.getRange(entry + 2, 2).setValue(request.assignee);
      else if (request.assignee) tab.appendRow([id, request.assignee]);
      SpreadsheetApp.flush();
      return gemApiJson_({ ok: true, id, assignee: request.assignee });
    }

    if (action === "delete") {
      if (rowIndex === -1) return gemApiJson_({ ok: false, code: "NOT_FOUND" });
      gemApiMarkDeleted_(book, register, header, bidColumn, id, deleted);
    } else {
      if (deleted.has(id) || (action === "create" && rowIndex !== -1)) return gemApiJson_({ ok: false, code: "CONFLICT" });
      if (action === "update" && rowIndex === -1) return gemApiJson_({ ok: false, code: "NOT_FOUND" });
      const fields = gemApiFields_(request.values, header);
      if (!fields) return gemApiJson_({ ok: false, code: "INVALID_FIELDS" });
      gemApiWriteFields_(book, register, header, rows, bidColumn, rowIndex, id, fields, action === "create");
    }
    SpreadsheetApp.flush();
    return gemApiJson_({ ok: true, id });
  } catch (error) {
    console.error("GeM web app could not complete the request.", error.message);
    return gemApiJson_({ ok: false, code: "SHEET_ERROR" });
  } finally {
    lock.releaseLock();
  }
}

function gemApiJson_(result) {
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function gemApiTokenMatches_(provided, secret) {
  if (typeof provided !== "string" || provided.length > 1024) return false;
  const algorithm = Utilities.DigestAlgorithm.SHA_256;
  const expected = Utilities.computeDigest(algorithm, secret);
  const actual = Utilities.computeDigest(algorithm, provided);
  let difference = 0;
  for (let index = 0; index < expected.length; index++) difference |= expected[index] ^ actual[index];
  return difference === 0;
}

const gemApiBid_ = value => String(value == null ? "" : value).trim().toUpperCase();
const gemApiValidBid_ = id => /^GEM\/\d{4}\/[BR]\/\d{1,18}$/.test(id);
const gemApiIsDeleted_ = value => /^(?:yes|true|delete|deleted|1)$/i.test(String(value).trim());

function gemApiTab_(book, name, labels, create = false) {
  const tab = book.getSheetByName(name) || (create ? book.insertSheet(name) : null);
  if (!tab) return { tab, rows: [] };
  if (!tab.getLastRow()) {
    if (create) tab.getRange(1, 1, 1, labels.length).setValues([labels]).setFontWeight("bold");
    return { tab, rows: [] };
  }
  const [header, ...rows] = tab.getRange(1, 1, tab.getLastRow(), labels.length).getValues();
  if (!labels.every((label, index) => header[index] === label)) throw new Error("Unexpected columns in " + name);
  return { tab, rows };
}

function gemApiDeleted_(book) {
  const { rows } = gemApiTab_(book, GEM_API.deleted, GEM_API.deletedHeader);
  return new Set(rows.filter(row => gemApiIsDeleted_(row[1])).map(row => gemApiBid_(row[0])));
}

function gemApiMarkDeleted_(book, register, header, bidColumn, id, deleted) {
  const { tab } = gemApiTab_(book, GEM_API.deleted, GEM_API.deletedHeader, true);
  gemApiAddMarker_(register, header, bidColumn, GEM_API.marker, bids =>
    `IF(COUNTIF('${GEM_API.deleted}'!$A$2:$A,${bids})>0,"Yes","")`);
  if (!deleted.has(id)) tab.appendRow([id, "Yes", new Date().toISOString()]);
}

function gemApiAddMarker_(register, header, bidColumn, marker, valueFormula) {
  if (header.includes(marker)) return;
  // Put the formula beyond the columns the watcher replaces and match by bid number.
  const column = Math.max(GEM_API.fields.length + 1, register.getLastColumn()) + 1;
  const width = register.getMaxColumns();
  if (column > width) register.insertColumnsAfter(width, column - width);
  const letter = register.getRange(1, bidColumn + 1).getA1Notation().replace(/\d+$/, "");
  const bids = `$${letter}$2:$${letter}`;
  register.getRange(1, column).setFormula(`={"${marker}";ARRAYFORMULA(IF(${bids}="","",${valueFormula(bids)}))}`);
}

function gemApiFavorites_(book, register, header, id, saved, seed) {
  const { tab: existing, rows } = gemApiTab_(book, GEM_API.favorites, GEM_API.favoriteHeader);
  const initialized = Boolean(existing?.getLastRow());
  if (!initialized && !Array.isArray(seed)) return null;
  const tab = existing || book.insertSheet(GEM_API.favorites);
  const favorites = new Map([...rows].reverse().filter(row => gemApiValidBid_(gemApiBid_(row[0])))
    .map(row => [gemApiBid_(row[0]), /^yes$/i.test(String(row[1]).trim())]));
  if (!initialized && Array.isArray(seed)) {
    for (const bid of seed.map(gemApiBid_).filter(gemApiValidBid_)) favorites.set(bid, true);
  }
  if (id) favorites.set(id, saved);

  if (!initialized) {
    const values = [GEM_API.favoriteHeader, ...[...favorites].map(([bid, starred]) => [bid, starred ? "Yes" : "No"])];
    const height = tab.getMaxRows();
    if (values.length > height) tab.insertRowsAfter(height, values.length - height);
    tab.getRange(1, 1, values.length, 2).setValues(values);
    tab.getRange(1, 1, 1, 2).setFontWeight("bold");
  } else if (id) {
    const rowIndex = rows.findIndex(row => gemApiBid_(row[0]) === id);
    if (rowIndex < 0) tab.appendRow([id, saved ? "Yes" : "No"]);
    else tab.getRange(rowIndex + 2, 2).setValue(saved ? "Yes" : "No");
  }

  gemApiAddMarker_(register, header, header.indexOf("Bid number"), GEM_API.favoriteMarker, bids =>
    `IF(UPPER(TRIM(IFNA(VLOOKUP(${bids},'${GEM_API.favorites}'!$A$2:$B,2,FALSE),"No")))="YES","Yes","No")`);
  return [...favorites].filter(([, starred]) => starred).map(([bid]) => bid);
}

function gemApiFields_(submitted, header) {
  if (!submitted || typeof submitted !== "object" || Array.isArray(submitted)) return null;
  const entries = Object.entries(submitted);
  if (!entries.length) return null;
  for (const [name, value] of entries) {
    if (!GEM_API.fields.includes(name) || !header.includes(name)) return null;
    if (value === "" || value === null) continue;
    if (GEM_API.numbers.includes(name)) {
      if (!Number.isFinite(value) || value < 0) return null;
    } else if (typeof value !== "string" || value.length > 12000) return null;
    if (GEM_API.dates.includes(name) && gemApiDate_(value) === null) return null;
    if (name === "Main PDF" && !/^https?:\/\/[^\s<>"]+$/i.test(value)) return null;
  }
  return Object.fromEntries(entries.map(([name, value]) => [name, value === null ? "" : value]));
}

function gemApiDate_(value) {
  const accepted = /^\d{4}-\d{2}-\d{2}(?:(?:T| )\d{2}:\d{2}(?::\d{2})?)?$/;
  if (!accepted.test(value)) return null;
  const literal = value.replace(" ", "T");
  const parsed = new Date(literal.length === 10 ? literal + "T00:00:00Z" : literal + "Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, literal.length) !== literal) return null;
  return parsed.getTime() / 86400000 + 25569;
}

function gemApiCell_(name, value) {
  if (value === "" || typeof value === "number") return value;
  if (GEM_API.dates.includes(name)) return gemApiDate_(value);
  if (name === "Main PDF") return `=HYPERLINK("${value}","Open PDF")`;
  return /^\s*[=+@-]/.test(value) ? "'" + value : value;
}

const gemApiDateFormat_ = value => value.length > 10 ? "dd mmm yyyy hh:mm" : "dd mmm yyyy";

function gemApiReadValue_(value, format, timeZone) {
  if (!(value instanceof Date)) return value;
  return Utilities.formatDate(value, timeZone, /[hs]/i.test(format) ? "yyyy-MM-dd'T'HH:mm:ss" : "yyyy-MM-dd");
}

function gemApiReadLink_(formula, richText) {
  const link = /^=HYPERLINK\("((?:[^"]|"")+)"\s*[,;]/i.exec(formula);
  return link ? link[1].replace(/""/g, '"') : richText && richText.getLinkUrl();
}

function gemApiWriteFields_(book, register, header, rows, bidColumn, rowIndex, id, fields, created) {
  const { tab, rows: changes } = gemApiTab_(book, GEM_API.changes, GEM_API.changesHeader, true);
  const previous = changes.findIndex(row => gemApiBid_(row[0]) === id);
  const saved = previous < 0 ? {} : JSON.parse(changes[previous][2]);
  const merged = { ...saved, ...fields };
  const entry = [id, created || (previous >= 0 && changes[previous][1] === true), JSON.stringify(merged)];
  if (entry[2].length > 48000) throw new Error("Tender changes are too large to store.");
  if (previous < 0) tab.appendRow(entry);
  else tab.getRange(previous + 2, 1, 1, entry.length).setValues([entry]);

  const lastBid = rows.reduce((last, row, index) => gemApiBid_(row[bidColumn]) ? index + 2 : last, 1);
  const number = created ? lastBid + 1 : rowIndex + 2;
  const height = register.getMaxRows();
  if (number > height) register.insertRowsAfter(height, number - height);
  for (const [name, value] of Object.entries(merged)) {
    const column = header.indexOf(name);
    if (column === -1) continue;
    const cell = register.getRange(number, column + 1);
    cell.setValue(gemApiCell_(name, value));
    if (GEM_API.dates.includes(name)) cell.setNumberFormat(gemApiDateFormat_(value));
  }
  if (created) register.getRange(number, bidColumn + 1).setValue(id);
}

// The PDF watcher calls this before replacing the register's rows.
function gemApiApplyChanges_(book, header, rows, formats) {
  const { rows: changes } = gemApiTab_(book, GEM_API.changes, GEM_API.changesHeader);
  const rowByBid = new Map(rows.map((row, index) => [gemApiBid_(row[0]), index]));
  for (const [bid, created, payload] of changes) {
    const id = gemApiBid_(bid);
    let row = rowByBid.get(id);
    if (row === undefined && created === true) {
      row = rows.length;
      rows.push([id, ...new Array(header.length - 1).fill("")]);
      formats.push(GEM_API.dates.map(() => gemApiDateFormat_("")));
    }
    if (row === undefined) continue;
    for (const [name, value] of Object.entries(JSON.parse(payload))) {
      const column = header.indexOf(name);
      if (column === -1 || !GEM_API.fields.includes(name)) continue;
      rows[row][column] = gemApiCell_(name, value);
      const dateIndex = GEM_API.dates.indexOf(name);
      if (dateIndex !== -1) formats[row][dateIndex] = gemApiDateFormat_(value);
    }
  }
}
