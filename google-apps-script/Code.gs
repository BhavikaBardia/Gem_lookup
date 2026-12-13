// Run importGeMPdfs once from the editor, then run startGeMWatcher to schedule it.
const GEM_CONFIG = {
  folderIds: ["125j2FtwXiEvmkdYWWYhaAPF5xhV1hoLC"],
  pollMinutes: 15,
  maxPdfsPerRun: 8,
};

const GEM_COLUMNS = {
  "GeM Tenders": [
    "Bid number", "Category", "Department Name", "Address", "Closing (IST)", "EMD required", "ePBG required",
    "Organisation Name", "State Name", "Customer", "Item / scope", "Quantity", "EMD (INR)", "ePBG (%)",
    "RA enabled", "OEM authorization", "Bid start (IST)", "Start date source", "OEM evidence", "Main PDF",
    "Links found", "Review",
  ],
  "GeM Documents": [
    "Drive ID", "File version", "File", "Source PDF", "Bid number", "Type", "OEM finding",
    "OEM evidence", "Read issue", "Last attempt", "Extracted data", "Content checksum", "Read status",
  ],
  "GeM Start Dates": ["Bid number", "Start date in IST (YYYY-MM-DD or YYYY-MM-DD HH:mm)", "Source URL"],
};

const GEM_BID_NUMBER = /\bGEM\s*[/_-]\s*(\d{4})\s*[/_-]\s*([BR])\s*[/_-]\s*(\d+)\b/gi;
const GEM_OEM = /\b(?:(?:OEM|original equipment manufacturer|manufacturers?)(?:['’]s|')?\s+authori[sz]ation(?:\s+(?:letter|form|certificate))?|authori[sz]ation(?:\s+(?:letter|form|certificate))?\s+from\s+(?:the\s+)?(?:OEM|manufacturer))\b/i;
// The PDF's combined Ministry/State field can also contain central ministries.
const GEM_STATES = new Set((
  "andhrapradesh arunachalpradesh assam bihar chhattisgarh goa gujarat haryana himachalpradesh jharkhand " +
  "karnataka kerala madhyapradesh maharashtra manipur meghalaya mizoram nagaland odisha orissa punjab " +
  "rajasthan sikkim tamilnadu telangana tripura uttarpradesh uttarakhand westbengal " +
  "andamanandnicobarislands chandigarh dadraandnagarhavelianddamananddiu delhi nctdelhi nctofdelhi " +
  "delhinct jammuandkashmir jammukashmir ladakh lakshadweep puducherry pondicherry"
).split(" "));

function startGeMWatcher() {
  gemTarget_();
  gemFolders_();
  const exists = ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === "importGeMPdfs");
  if (!exists) ScriptApp.newTrigger("importGeMPdfs").timeBased().everyMinutes(GEM_CONFIG.pollMinutes).create();
}

function importGeMPdfs(event) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const deadline = Date.now() + 4 * 60 * 1000;
    const book = gemTarget_();
    const documents = gemSheet_(book, "GeM Documents");
    const { ledger, byChecksum } = gemLoadReadLog_(documents, deadline);
    const pending = gemFolders_();
    const seen = new Set();
    let attempts = 0;
    while (pending.length && attempts < GEM_CONFIG.maxPdfsPerRun && Date.now() < deadline) {
      const folder = pending.pop();
      if (seen.has(folder.getId())) continue;
      seen.add(folder.getId());
      const files = folder.getFilesByType(MimeType.PDF);
      while (files.hasNext() && attempts < GEM_CONFIG.maxPdfsPerRun && Date.now() < deadline) {
        const file = files.next();
        const id = file.getId();
        const old = ledger.get(id);
        const version = file.getLastUpdated().getTime();
        const name = file.getName();
        const same = old && old.row[1] === version && gemLiteral_(old.row[2]) === gemLiteral_(name);
        if (same && (!old.row[8] || (event && event.triggerUid && Date.now() - old.row[9] < 60 * 60 * 1000))) continue;

        attempts++;
        let parsed = old && old.row[10] ? JSON.parse(old.row[10]) : null;
        let issue = "";
        let checksum = "";
        let status = "Read";
        try {
          checksum = gemPdfChecksum_(id);
          const cached = checksum && byChecksum.get(checksum);
          const previousRead = old && old.row[10] && !old.row[8];
          if (previousRead && (!old.row[11] || !checksum || old.row[11] === checksum)) {
            // An existing read stays valid on a rename or other metadata-only update.
            checksum = checksum || old.row[11];
            parsed = gemAssociatePdf_(parsed, name);
            status = old.row[12];
          } else if (cached) {
            parsed = gemAssociatePdf_(JSON.parse(cached.row[10]), name);
            status = "Reused";
          } else {
            const doc = gemReadPdf_(file);
            const extracted = gemExtract_(doc.text, name, doc.tables);
            if (!extracted.hasText) throw new Error("PDF conversion returned no text.");
            if (checksum && checksum !== gemPdfChecksum_(id)) throw new Error("PDF changed during import. It will be retried.");
            parsed = extracted;
          }
        } catch (error) {
          issue = String((error && error.message) || error || "PDF import failed.").slice(0, 300);
          status = "Retry";
        }
        parsed = parsed || gemExtract_("", name);
        parsed.sourceUrl = file.getUrl();
        const row = [
          id, version, gemLiteral_(name), gemLink_(file.getUrl(), "Open PDF"), parsed.bid || "",
          parsed.kind || "", parsed.oem ? parsed.oem.status : "", gemLiteral_(parsed.oem && parsed.oem.evidence),
          gemLiteral_(issue), Date.now(), JSON.stringify(parsed), checksum, status,
        ];
        // Keep successful history when new content replaces a Drive file, or when reading fails.
        const keepHistory = old && !old.row[8] && (issue || (old.row[11] && checksum !== old.row[11]));
        const number = old && !keepHistory ? old.number : documents.getLastRow() + 1;
        gemEnsureRows_(documents, number);
        documents.getRange(number, 1, 1, row.length).setValues([row]);
        const entry = { number, row };
        ledger.set(id, entry);
        if (checksum && !issue) byChecksum.set(checksum, entry);
      }
      const subfolders = folder.getFolders();
      while (subfolders.hasNext() && Date.now() < deadline) pending.push(subfolders.next());
    }
    gemWriteRegister_(book, ledger);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

function gemPdfChecksum_(id) {
  return Drive.Files.get(id, { fields: "md5Checksum", supportsAllDrives: true }).md5Checksum || "";
}

function gemLoadReadLog_(sheet, deadline) {
  const ledger = new Map();
  const byChecksum = new Map();
  gemRows_(sheet, GEM_COLUMNS["GeM Documents"].length).forEach((row, index) => {
    const id = String(row[0]);
    if (!id) return;
    const number = index + 2;
    if (!row[12] && row[10] && Date.now() < deadline) {
      // Seed the new log from rows written before checksums were tracked, without opening their PDFs.
      row[12] = row[8] ? "Retry" : "Read";
      if (!row[8]) {
        try {
          row[11] = gemPdfChecksum_(id);
        } catch (error) {
          console.warn("Could not add a checksum to the existing GeM Documents row " + number);
        }
      }
      sheet.getRange(number, 12, 1, 2).setValues([[row[11], row[12]]]);
    }
    const entry = { row, number };
    const previous = ledger.get(id);
    if (!previous || row[9] >= previous.row[9]) ledger.set(id, entry);
    if (row[11] && row[10] && !row[8] && !byChecksum.has(row[11])) byChecksum.set(row[11], entry);
  });
  return { ledger, byChecksum };
}

function gemTarget_() {
  if (typeof Drive === "undefined") throw new Error("Add the Drive API under Apps Script Services.");
  const properties = PropertiesService.getScriptProperties();
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) properties.setProperty("GEM_SPREADSHEET_ID", active.getId());
  const id = properties.getProperty("GEM_SPREADSHEET_ID");
  if (!id) throw new Error("Open the Google Sheet and run importGeMPdfs once from its Apps Script editor.");
  return active || SpreadsheetApp.openById(id);
}

function gemFolders_() {
  if (!GEM_CONFIG.folderIds.length || GEM_CONFIG.folderIds.some(id => !/^[\w-]{10,}$/.test(id) || id.startsWith("PASTE_"))) {
    throw new Error("Set folderIds at the top of Code.gs to the Google Drive folder IDs.");
  }
  return GEM_CONFIG.folderIds.map(id => DriveApp.getFolderById(id));
}

function gemSheet_(book, name) {
  const sheet = book.getSheetByName(name) || book.insertSheet(name);
  const headers = GEM_COLUMNS[name];
  const gridWidth = sheet.getMaxColumns();
  if (gridWidth < headers.length) sheet.insertColumnsAfter(gridWidth, headers.length - gridWidth);
  const header = sheet.getRange(1, 1, 1, headers.length);
  if (!sheet.getLastRow()) {
    gemSetHeader_(header, headers);
    sheet.setFrozenRows(1);
    sheet.setRowHeight(1, 36);
    sheet.setColumnWidths(1, headers.length, 155);
    if (name === "GeM Start Dates") sheet.getRange("B:B").setNumberFormat("@");
    if (name === "GeM Documents") sheet.hideColumns(10, 3);
    return sheet;
  }

  const current = header.getValues()[0];
  if (current.every((value, index) => value === headers[index])) return sheet;
  if (name === "GeM Tenders") {
    gemReorderTenderColumns_(sheet, headers);
    return sheet;
  }
  if (name === "GeM Documents" && gemUpgradeDocumentHeader_(sheet, current, headers)) {
    return sheet;
  }
  throw new Error("The header of " + name + " does not match Code.gs. Use a new sheet or restore its header.");
}

function gemUpgradeDocumentHeader_(sheet, current, headers) {
  const oldWidth = 11;
  if (!current.slice(0, oldWidth).every((value, index) => value === headers[index])) return false;
  if (current.slice(oldWidth).some(value => value !== "")) return false;
  const added = headers.slice(oldWidth);
  const range = sheet.getRange(1, oldWidth + 1, 1, added.length);
  gemSetHeader_(range, added);
  sheet.hideColumns(12, 1);
  return true;
}

function gemSetHeader_(range, labels) {
  range.setValues([labels]);
  range.setBackground("#23445e");
  range.setFontColor("#ffffff");
  range.setFontWeight("bold");
  range.setWrap(true);
}

function gemReorderTenderColumns_(sheet, headers) {
  const existing = sheet.getRange(1, 1, 1, Math.max(headers.length, sheet.getLastColumn())).getValues()[0];
  const additions = new Set(["Department Name", "Organisation Name", "Address", "State Name", "ePBG required", "ePBG (%)"]);
  if (headers.some(label => !additions.has(label) && !existing.includes(label)) ||
      headers.some(label => existing.indexOf(label) !== existing.lastIndexOf(label))) {
    throw new Error("The GeM Tenders headers do not match a supported register layout.");
  }

  const criteria = [];
  const filter = sheet.getFilter();
  if (filter) {
    const range = filter.getRange();
    for (let column = range.getColumn(); column <= range.getLastColumn(); column++) {
      const label = existing[column - 1];
      const rule = filter.getColumnFilterCriteria(column);
      if (rule && headers.includes(label)) criteria.push([label, rule]);
    }
    filter.remove();
  }

  headers.forEach((label, index) => {
    const from = existing.indexOf(label);
    if (from === index) return;
    if (from >= 0) {
      sheet.moveColumns(sheet.getRange(1, from + 1, 1, 1), index + 1);
      existing.splice(from, 1);
      existing.splice(index, 0, label);
      return;
    }
    const blank = !existing[index] && sheet.getRange(1, index + 1, sheet.getLastRow(), 1).isBlank();
    if (!blank) {
      sheet.insertColumnsBefore(index + 1, 1);
      existing.splice(index, 0, "");
    }
    sheet.getRange(1, index + 1).setValue(label);
    existing[index] = label;
  });
  sheet.getRange(1, 1, 1, headers.length)
    .setBackground("#23445e").setFontColor("#ffffff").setFontWeight("bold").setWrap(true);
  if (filter) {
    const movedFilter = sheet.getRange(1, 1, sheet.getMaxRows(), headers.length).createFilter();
    for (const [label, rule] of criteria) movedFilter.setColumnFilterCriteria(headers.indexOf(label) + 1, rule);
  }
}

function gemRows_(sheet, count) {
  return sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, count).getValues() : [];
}

function gemEnsureRows_(sheet, lastRow) {
  const max = sheet.getMaxRows();
  if (lastRow > max) sheet.insertRowsAfter(max, Math.max(100, lastRow - max));
}

function gemReadPdf_(file) {
  const temporary = Drive.Files.create(
    { name: "GeM temporary OCR " + file.getId(), mimeType: "application/vnd.google-apps.document" },
    file.getBlob().setContentType("application/pdf"),
    { fields: "id", ocrLanguage: "en" },
  );
  try {
    const body = DocumentApp.openById(temporary.id).getBody();
    const tables = (body.getTables() || []).map(table => {
      const rows = [];
      for (let i = 0; i < table.getNumRows(); i++) {
        const row = table.getRow(i);
        const cells = [];
        for (let j = 0; j < row.getNumCells(); j++) cells.push(row.getCell(j).getText());
        rows.push(cells);
      }
      return rows;
    });
    return { text: body.getText(), tables };
  } finally {
    // Only the temporary Google Doc created above is moved to Trash.
    Drive.Files.update({ trashed: true }, temporary.id, null, { fields: "id,trashed" });
  }
}

function gemExtract_(text, filename, tables = []) {
  const lines = text.normalize("NFKC").replace(/\(cid:\d+\)/gi, "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const header = lines.slice(0, 125);
  const textBid = gemBid_(header.join(" ")) || gemBid_(text);
  const category = gemField_(header, /Item Categor(?:y|ies)|GeM Category/);
  const fields = gemBuyerFields_(header, tables);
  const customer = fields.organisation || gemField_(header, /Buyer Name/, undefined, true) || fields.department;
  const bidHeader = /\b(?:bid|RA) (?:document|number)\b/i.test(header.slice(0, 18).join(" "));
  const quantity = gemAmount_(gemField_(header, /Total Quantity/));
  const amount = gemAmount_(gemField_(header, /EMD Amount(?:\s*\((?:in\s+)?(?:INR|Rs\.?)\))?/));
  const statedEmd = gemField_(header, /EMD Required|EMD Applicable/, gemYesNo_);
  const sectionEmd = gemField_(gemSecuritySection_(header, "EMD"), /Required|Applicable/, gemYesNo_);
  const emd = statedEmd || sectionEmd || (amount !== "" ? (amount > 0 ? "Yes" : "No") : "Unknown");
  const compatibleEmd = (emd === "No" && amount > 0) || (emd === "Yes" && amount === 0) ? "Unknown" : emd;
  const epbgSection = gemSecuritySection_(lines, "ePBG");
  const epbgPercentage = gemField_(lines, /ePBG Percentage(?:\s*\(%\))*/, gemPercent_);
  const epbgPercent = epbgPercentage === "" ?
    gemField_(epbgSection, /Percentage(?:\s*\(%\))*/, gemPercent_) : epbgPercentage;
  const epbgStated = gemField_(lines, /ePBG (?:Required|Applicable)|Performance Bank Guarantee Required/, gemYesNo_) ||
    gemField_(epbgSection, /Required|Applicable/, gemYesNo_);
  const epbgConflict = (epbgStated === "No" && epbgPercent > 0) || (epbgStated === "Yes" && epbgPercent === 0);
  const epbg = epbgConflict ? "Unknown" : epbgStated || (epbgPercent > 0 ? "Yes" : "Unknown");
  const ra = gemField_(header, /Bid to RA enabled|Reverse Auction enabled|RA enabled/, gemYesNo_) || "Unknown";
  const start = gemField_(header, /Bid (?:Submission )?Start Date(?:\s*(?:\/|and)\s*Time)?/, gemDate_);
  const closing = gemField_(header, /Bid End Date(?:\s*\/\s*Time)?/, gemDate_);
  const dated = gemField_(header, /Dated/, gemDate_);
  const item = gemField_(header, /Item Description|Item Name|BOQ Title|Service Description/) || category;
  const sellerDocs = gemField_(header, /Documents? required from seller/);
  const links = [...new Set((text.match(/https?:\/\/[^\s<>"\u200b]+/gi) || [])
    .map(link => link.replace(/[.,;:)\]]+$/, "")).filter(link => link.length <= 2048))].slice(0, 12);
  return gemAssociatePdf_({
    textBid, bidHeader, category, customer, ...fields, addresses: gemAddresses_(lines, tables),
    item, quantity, emd: compatibleEmd, amount, epbg, epbgPercent, epbgConflict, ra, start, closing, dated,
    oem: gemOem_(lines, sellerDocs), links, hasText: lines.length > 0,
  }, filename);
}

function gemBuyerFields_(header, tables) {
  const fields = { department: "", organisation: "", state: "" };
  for (const table of tables) {
    for (const row of table) {
      for (let column = 0; column < row.length - 1; column++) {
        const label = gemCleanCell_(row[column]);
        const value = gemCleanCell_(row[column + 1]);
        if (/(?:^|\/)\s*Department Name$/i.test(label)) fields.department = fields.department || value;
        if (/(?:^|\/)\s*Organi[sz]ation Name$/i.test(label)) fields.organisation = fields.organisation || value;
        if (/(?:^|\/)\s*State Name$/i.test(label)) fields.state = fields.state || gemStateName_(value);
      }
    }
  }
  fields.department = fields.department || gemField_(header, /Department Name/, undefined, true);
  fields.organisation = fields.organisation || gemField_(header, /Organi[sz]ation Name/, undefined, true);
  fields.state = fields.state || gemField_(header, /(?:Ministry\s*\/\s*)?State Name/, gemStateName_);
  return fields;
}

function gemStateName_(value) {
  const name = gemCleanCell_(value);
  const key = name.toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
  return GEM_STATES.has(key) ? name : "";
}

function gemCleanCell_(value) {
  return String(value == null ? "" : value).normalize("NFKC").replace(/\(cid:\d+\)/gi, "")
    .replace(/\s+/g, " ").trim();
}

function gemAddresses_(lines, tables) {
  const addresses = new Set();
  for (const table of tables) {
    const header = table.findIndex(row => row.some(cell => /(?:^|\/)\s*(?:Consignee|Delivery|Shipping)\s+Address$/i
      .test(gemCleanCell_(cell))) ||
      (/\b(?:consignee|reporting\s*\/?\s*officer|delivery\s+days)\b/i.test(row.map(gemCleanCell_).join(" ")) &&
        row.some(cell => /(?:^|\/)\s*Address$/i.test(gemCleanCell_(cell)))));
    if (header < 0) continue;
    const column = table[header].findIndex(cell => /(?:^|\/)\s*(?:(?:Consignee|Delivery|Shipping)\s+)?Address$/i
      .test(gemCleanCell_(cell)));
    for (const row of table.slice(header + 1)) {
      const address = gemFormatAddress_(row[column]);
      if (address && !/^(?:address|n\/?a|none|-)$/i.test(address)) addresses.add(address);
    }
  }
  if (addresses.size) return [...addresses];

  const start = lines.findIndex(line => /\b(?:Consignees?\s*\/\s*Reporting\s+Officer|Consignee Details)\b/i.test(line));
  if (start === -1) {
    const explicit = gemField_(lines, /(?:Consignee|Delivery|Shipping) Address/, gemLabelledAddress_);
    return explicit ? [explicit] : [];
  }
  const section = [];
  for (const line of lines.slice(start + 1, start + 50)) {
    if (/\b(?:Buyer Added Bid Specific Terms|Disclaimer)\b/i.test(line)) break;
    section.push(line);
  }
  const explicit = gemField_(section, /(?:(?:Consignee|Delivery|Shipping) )?Address/, gemLabelledAddress_);
  if (explicit) return [explicit];

  // In a flattened GeM consignee table, some addresses begin and end with the same PIN.
  for (let i = 0; i < section.length; i++) {
    const pin = /^(\d{6})\s*,\s*[A-Za-z]/.exec(section[i]);
    if (!pin) continue;
    const tail = new RegExp("\\b" + pin[1] + "$");
    const chunks = [section[i]];
    for (let j = i + 1; j < section.length; j++) {
      const line = section[j];
      if (/^\d{6}\s*,/.test(line)) break;
      const mixed = /^\d+\s+(.+?)\s+\d+\s+\d+$/.exec(line);
      if (mixed) {
        const addressPart = /\b(?:Government|Plot|Ward|Village|Sector|Street|Industrial Estate)\b.+/i.exec(mixed[1]);
        if (!addressPart) break;
        chunks.push(addressPart[0]);
      } else {
        chunks.push(line);
      }
      if (tail.test(line)) {
        addresses.add(gemFormatAddress_(chunks.join(" ")));
        i = j;
        break;
      }
    }
  }
  return [...addresses];
}

function gemLabelledAddress_(value) {
  return /[\p{L}]/u.test(value) && /,|\d{6}\b/.test(value) &&
    !/\b(?:quantity|delivery days|consignee reporting)\b/i.test(value) ? gemFormatAddress_(value) : "";
}

function gemFormatAddress_(value) {
  return gemCleanCell_(value).replace(/-\s+(?=\d{6}$)/, "-").replace(/,\s*/g, ", ");
}

function gemAssociatePdf_(parsed, filename) {
  const annexure = /\b(?:corrigendum|addendum|annexure|annex|atc|specifications?|boq|authorization|authorisation)\b/i
    .test(filename.replace(/_/g, " "));
  const bidHeader = parsed.bidHeader == null ? parsed.kind === "Bid document" : parsed.bidHeader;
  const textBid = parsed.textBid == null ? parsed.bid : parsed.textBid;
  return {
    ...parsed,
    bid: textBid || gemBid_(filename),
    kind: !annexure && bidHeader ? "Bid document" : "Related PDF",
  };
}

function gemBid_(text) {
  const ids = new Set();
  const matches = new RegExp(GEM_BID_NUMBER);
  let match;
  while ((match = matches.exec(text)) !== null) {
    ids.add(`GEM/${match[1]}/${match[2].toUpperCase()}/${match[3]}`);
  }
  return ids.size === 1 ? [...ids][0] : "";
}

function gemField_(lines, label, parse = value => value.trim().slice(0, 1000), joinWrapped = false) {
  const pattern = new RegExp("(?:^|/\\s*)(?:" + label.source + ")(?=\\s|:|$)\\s*:?\\s*(.*)$", "i");
  const plainText = /^[A-Za-z][A-Za-z0-9 .&(),'-]+$/;
  const continues = /\b(?:of|for|and|the|in)\s*$/i;
  for (let i = 0; i < lines.length; i++) {
    const match = pattern.exec(lines[i]);
    if (!match) continue;
    const offset = match[1] ? 0 : 1;
    let raw = match[1] || lines[i + 1] || "";
    if (joinWrapped && plainText.test(raw)) {
      const previous = lines[i - 1] || "";
      const next = lines[i + offset + 1] || "";
      if (offset && plainText.test(previous) && continues.test(previous)) raw = previous + " " + raw;
      if (continues.test(raw) && plainText.test(next)) raw += " " + next;
    }
    const value = parse(raw);
    if (value !== "" && value != null) return value;
  }
  return "";
}

function gemSecuritySection_(lines, name) {
  const heading = new RegExp("(?:^|/)\\s*" + name + "\\s+Details?\\b\\s*:?\\s*(.*)$", "i");
  const first = lines.findIndex(line => heading.test(line));
  if (first < 0) return [];
  const afterHeading = heading.exec(lines[first])[1];
  const section = afterHeading ? [afterHeading] : [];
  for (const line of lines.slice(first + 1, first + 9)) {
    if (/\b(?:(?:EMD|ePBG|Bid) Details?|Splitting|MSE Purchase Preference|MII Purchase Preference)\b/i.test(line)) break;
    section.push(line);
  }
  return section;
}

function gemPercent_(value) {
  const match = /^(\d+(?:\.\d+)?)\s*%?$/.exec(value);
  return match && Number(match[1]) <= 100 ? Number(match[1]) : "";
}

function gemYesNo_(value) {
  const match = /^(yes|no)\b/i.exec(value);
  return match ? match[1].slice(0, 1).toUpperCase() + match[1].slice(1).toLowerCase() : "";
}

function gemAmount_(value) {
  const match = /^(?:(?:₹|INR|Rs\.)\s*)?(\d[\d,]*(?:\.\d{1,2})?)(?:\s*\w+|\/-)?$/i.exec(value);
  return match ? Number(match[1].replace(/,/g, "")) : "";
}

function gemDate_(value) {
  const match = /^(?:(\d{2})[-/](\d{2})[-/](\d{4})|(\d{4})-(\d{2})-(\d{2}))(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?(?:\s*IST)?$/i.exec(value.trim());
  if (!match) return "";
  const [, dayFirst, monthFirst, yearLast, yearFirst, monthLast, dayLast, hour, minute, second, period] = match;
  const year = +(yearLast || yearFirst);
  const month = +(monthFirst || monthLast);
  const day = +(dayFirst || dayLast);
  const localHour = !period ? +(hour || 0) : (+hour % 12) + (period.toUpperCase() === "PM" ? 12 : 0);
  const time = new Date(Date.UTC(year, month - 1, day, localHour, +(minute || 0), +(second || 0)));
  if (time.getUTCFullYear() !== year || time.getUTCMonth() + 1 !== month || time.getUTCDate() !== day ||
      localHour > 23 || +minute > 59 || +second > 59 || (period && (+hour < 1 || +hour > 12))) return "";
  return hour ? time.toISOString().slice(0, 19) : time.toISOString().slice(0, 10);
}

function gemOem_(lines, sellerDocs) {
  const findings = new Map();
  const clauses = lines.join("\n").split(/(?<=[.!?;])\s+|\n(?=\s*\d+\.\s)/);
  for (const clause of clauses) {
    const text = clause.replace(/\s+/g, " ");
    const term = GEM_OEM.exec(text);
    if (!term) continue;
    const before = text.slice(Math.max(0, term.index - 95), term.index);
    const after = text.slice(term.index + term[0].length, term.index + term[0].length + 115);
    const no = /^\s*[:(–-]?\s*(?:is\s+)?(?:not required|not mandatory|optional|(?:shall be )?waived|(?:required\s*:?\s*)?no\b)/i.test(after);
    const yes = /^\s*[:(–-]?\s*(?:is\s+)?(?:required|mandatory|yes\b|(?:must|shall) be (?:submitted|uploaded|provided|furnished))/i.test(after) ||
      /\b(?:must|shall|is required to)\s+(?:submit|upload|provide|furnish)\b[^.;]{0,55}$/i.test(before);
    if (!no && !yes) continue;
    const evidence = (before + term[0] + after).trim();
    const conditional = /\b(?:if|where|whenever|when|in case of|only for|required for)\b[^.;]{0,100}\b(?:resellers?|dealers?|distributors?|manufacturers?|OEMs?)\b/i.test(evidence);
    findings.set(conditional ? "Conditional" : no ? "No" : "Yes", evidence);
  }
  if (!findings.size && GEM_OEM.test(sellerDocs)) findings.set("Yes", sellerDocs);
  if (findings.size === 1) {
    const [status, evidence] = [...findings.entries()][0];
    return { status, evidence };
  }
  return {
    status: "Check documents",
    evidence: findings.size ? "Different OEM authorization statements appear in this PDF." :
      /requested in ATC/i.test(sellerDocs) || /certificate\s*\(\s*requested in ATC\s*\)/i.test(lines.join(" ")) ?
        "Seller documents mention an unspecified ATC certificate." :
      "The extracted text has no explicit OEM authorization statement.",
  };
}

function gemWriteRegister_(book, ledger) {
  const headers = GEM_COLUMNS["GeM Tenders"];
  const dates = gemSheet_(book, "GeM Start Dates");
  const overrides = new Map(gemRows_(dates, 3).map(row => [
    gemBid_(String(row[0])), { date: gemDate_(String(row[1])), url: String(row[2]).trim() },
  ]));
  const register = gemSheet_(book, "GeM Tenders");
  const groups = new Map();
  for (const { row } of ledger.values()) {
    if (!row[10]) continue;
    const parsed = JSON.parse(row[10]);
    if (!parsed.bid) continue;
    if (!groups.has(parsed.bid)) groups.set(parsed.bid, []);
    groups.get(parsed.bid).push({ parsed, row });
  }
  const rows = [];
  const formats = [];
  for (const [bid, docs] of groups) {
    const mains = docs.filter(doc => doc.parsed.kind === "Bid document");
    mains.sort((a, b) => (b.parsed.dated || "").localeCompare(a.parsed.dated || "") || b.row[1] - a.row[1]);
    const main = mains[0];
    const data = main ? main.parsed : {};
    const findings = new Map();
    const review = [];
    // Prior copies are preserved in GeM Documents. Evaluate the current main PDF and related PDFs.
    for (const doc of docs.filter(doc => doc === main || doc.parsed.kind === "Related PDF")) {
      if (doc.row[8]) {
        review.push("Check unreadable or outdated PDF " + doc.row[2]);
        continue;
      }
      if (doc.parsed.oem.status !== "Check documents") {
        findings.set(doc.parsed.oem.status, doc.row[2] + " · " + doc.parsed.oem.evidence);
      } else if (doc.parsed.oem.evidence.startsWith("Different OEM")) {
        review.push("Check conflicting OEM wording in " + doc.row[2]);
      }
    }
    const [oem, evidence] = findings.size === 1 && !review.length ? [...findings.entries()][0] : [
      "Check documents",
      findings.size > 1 ? "The supplied PDFs give different OEM authorization answers." : (data.oem && data.oem.evidence) || "",
    ];
    const override = overrides.get(bid);
    const overrideDate = override && override.date;
    const start = data.start || overrideDate || "";
    if (!main) review.push("Add the main bid PDF");
    if (main && Object.prototype.hasOwnProperty.call(data, "addresses") && !data.addresses.length) {
      review.push("Check the consignee address in the source PDF");
    }
    if (data.epbgConflict) review.push("Check conflicting ePBG requirement and percentage in the source PDF");
    if (!start) review.push("Check bid start date on GeM");
    if (oem === "Check documents") review.push("Check OEM authorization in the ATC and buyer specifications");
    const links = [...new Set(docs.flatMap(doc => doc.parsed.links))].slice(0, 12);
    const values = {
      "Bid number": bid,
      "Category": gemLiteral_(data.category),
      "Department Name": gemLiteral_(data.department),
      "Address": gemLiteral_((data.addresses || []).join("\n")),
      "Closing (IST)": gemDateCell_(data.closing),
      "EMD required": data.emd || "",
      "ePBG required": data.epbg || "",
      "Organisation Name": gemLiteral_(data.organisation),
      "State Name": gemLiteral_(data.state),
      "Customer": gemLiteral_(data.customer),
      "Item / scope": gemLiteral_(data.item),
      "Quantity": data.quantity == null ? "" : data.quantity,
      "EMD (INR)": data.amount == null ? "" : data.amount,
      "ePBG (%)": data.epbgPercent == null ? "" : data.epbgPercent,
      "RA enabled": data.ra || "",
      "OEM authorization": oem,
      "Bid start (IST)": gemDateCell_(start),
      "Start date source": data.start ? "Main bid PDF" :
        overrideDate ? (gemLink_(override.url, "Recorded source") || "Manual entry") : "",
      "OEM evidence": gemLiteral_(evidence),
      "Main PDF": main ? gemLink_(data.sourceUrl, "Open PDF") : "",
      "Links found": gemLiteral_(links.join("\n")),
      "Review": gemLiteral_(review.join(" · ")),
    };
    rows.push(headers.map(label => values[label]));
    formats.push([gemDateFormat_(start), gemDateFormat_(data.closing)]);
  }
  const previous = Math.max(0, register.getLastRow() - 1);
  if (rows.length) {
    gemEnsureRows_(register, rows.length + 1);
    register.getRange(2, 1, rows.length, headers.length).setValues(rows).setWrap(true);
    ["Bid start (IST)", "Closing (IST)"].forEach((label, index) => {
      const dateColumn = headers.indexOf(label) + 1;
      register.getRange(2, dateColumn, formats.length, 1).setNumberFormats(formats.map(row => [row[index]]));
    });
  }
  if (previous > rows.length) {
    register.getRange(rows.length + 2, 1, previous - rows.length, headers.length).clearContent();
  }
  const filter = register.getFilter();
  const width = headers.length;
  const range = filter && filter.getRange();
  if (!range || range.getLastRow() < rows.length + 1 || range.getLastColumn() < width) {
    const criteria = [];
    if (filter) {
      for (let column = range.getColumn(); column <= range.getLastColumn(); column++) {
        const rule = filter.getColumnFilterCriteria(column);
        if (rule) criteria.push([column, rule]);
      }
      filter.remove();
    }
    const refreshed = register.getRange(1, 1, register.getMaxRows(), width).createFilter();
    for (const [column, rule] of criteria) refreshed.setColumnFilterCriteria(column, rule);
  }
}

function gemDateCell_(value) {
  if (!value) return "";
  return Date.parse(value.length === 10 ? value + "T00:00:00Z" : value + "Z") / 86400000 + 25569;
}

function gemDateFormat_(value) {
  return value && value.length === 19 ? "dd mmm yyyy hh:mm" : "dd mmm yyyy";
}

function gemLiteral_(value) {
  const text = String(value == null ? "" : value).slice(0, 12000);
  return /^\s*[=+\-@]/.test(text) ? "'" + text : text;
}

function gemLink_(url, label) {
  if (!/^https?:\/\/[^\s"]+$/i.test(url)) return "";
  return '=HYPERLINK("' + url + '","' + label.replace(/"/g, '""') + '")';
}
