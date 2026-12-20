import { sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { appsScriptEnabled, callAppsScript } from "./apps-script.mjs";
import { isDeleted, normalizeBidNumber } from "./tenders.mjs";

export const sheetId = process.env.GOOGLE_SHEET_ID || "1Q1tYUHIaeKAd5ZLGbjxaYyp2vtqw2uTONwXGtDDsjTY";
export const sheetGid = Number(process.env.GOOGLE_SHEET_GID ?? 279476442);
export const sheetUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/edit#gid=${sheetGid}`;
export const googleEnabled = appsScriptEnabled || Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_APPLICATION_CREDENTIALS);
export const googleWriteEnabled = googleEnabled && process.env.GOOGLE_SHEETS_WRITE === "1";

const tokenUrl = "https://oauth2.googleapis.com/token";
const sheetsUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}`;
const deletedTab = "GeM Deleted Tenders";
const deletedHeader = ["Bid number", "Deleted", "Deleted at (UTC)"];
const markerHeader = "Deleted in dashboard";
let token;

async function googleJson(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(8_000) });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    const reason = result?.error?.details?.find(detail => detail.reason === "SERVICE_DISABLED")?.reason;
    throw Object.assign(new Error(`Google returned HTTP ${response.status}`), { status: response.status, reason });
  }
  return response.json();
}

export function googleLoadWarning(error) {
  if (error.code === "APPS_SCRIPT") return error.message;
  if (error.reason === "SERVICE_DISABLED") return "Enable the Google Sheets API in the service account’s Google Cloud project.";
  if (error.code === "GOOGLE_CREDENTIALS" || [400, 401].includes(error.status)) return "Check the Google service account credentials in the Node server environment.";
  if (error.status === 403) return "Share the Google Sheet with the service account email and grant Viewer or Editor access.";
  if (error.status === 404 || error.code === "GOOGLE_TAB") return "Check the spreadsheet ID, tab ID, and service account access.";
  return "Google Sheets could not be reached. Try refreshing again.";
}

async function accessToken() {
  if (token?.expiresAt > Date.now() + 60_000) return token.value;
  let account;
  try {
    const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || await readFile(process.env.GOOGLE_APPLICATION_CREDENTIALS, "utf8");
    account = JSON.parse(raw);
    if (!account?.client_email || !account?.private_key) throw new Error();
  } catch {
    throw Object.assign(new Error("Invalid Google service account configuration"), { code: "GOOGLE_CREDENTIALS" });
  }
  const now = Math.floor(Date.now() / 1000);
  const encode = object => Buffer.from(JSON.stringify(object)).toString("base64url");
  const header = encode({ alg: "RS256", typ: "JWT" });
  const claims = encode({
    iss: account.client_email,
    scope: `https://www.googleapis.com/auth/spreadsheets${googleWriteEnabled ? "" : ".readonly"}`,
    aud: tokenUrl,
    iat: now,
    exp: now + 3600,
  });
  const assertion = `${header}.${claims}`;
  let signature;
  try {
    signature = sign("RSA-SHA256", Buffer.from(assertion), account.private_key).toString("base64url");
  } catch {
    throw Object.assign(new Error("Invalid Google service account private key"), { code: "GOOGLE_CREDENTIALS" });
  }
  const result = await googleJson(tokenUrl, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${assertion}.${signature}` }),
  });
  token = { value: result.access_token, expiresAt: Date.now() + result.expires_in * 1000 };
  return token.value;
}

function cellValue(cell) {
  const value = cell?.effectiveValue;
  if (!value) return null;
  const format = cell.effectiveFormat?.numberFormat?.type;
  if (typeof value.numberValue === "number" && ["DATE", "DATE_TIME"].includes(format)) {
    const milliseconds = Date.UTC(1899, 11, 30) + Math.round(value.numberValue * 86400) * 1000;
    return new Date(milliseconds).toISOString().slice(0, format === "DATE" ? 10 : 19);
  }
  return value.stringValue ?? value.numberValue ?? value.boolValue ?? null;
}

function sheetRows(sheet) {
  return (sheet?.data?.[0]?.rowData ?? []).map(row => ({
    values: (row.values ?? []).map(cellValue),
    links: (row.values ?? []).map(cell => cell?.hyperlink),
  }));
}

const quoteTitle = title => `'${title.replaceAll("'", "''")}'`;

async function readRegister() {
  const url = new URL(sheetsUrl);
  const options = { headers: { Authorization: `Bearer ${await accessToken()}` } };
  url.searchParams.set("fields", "sheets(properties(sheetId,title,gridProperties(columnCount)))");
  const metadata = await googleJson(url, options);
  const properties = (metadata.sheets ?? []).map(sheet => sheet.properties);
  const register = properties.find(sheet => sheet.sheetId === sheetGid);
  if (!register) throw Object.assign(new Error("The configured Google tab could not be found"), { code: "GOOGLE_TAB" });
  const ledger = properties.find(sheet => sheet.title === deletedTab);

  url.searchParams.append("ranges", quoteTitle(register.title));
  if (ledger) url.searchParams.append("ranges", `${quoteTitle(deletedTab)}!A:C`);
  url.searchParams.set("fields", "sheets(properties(sheetId),data(rowData(values(effectiveValue,effectiveFormat(numberFormat(type)),hyperlink))))");
  const spreadsheet = await googleJson(url, options);
  const sheet = spreadsheet.sheets?.find(item => item.properties.sheetId === register.sheetId);
  if (!sheet) throw new Error("The configured Google tab could not be read");
  const ledgerRows = sheetRows(spreadsheet.sheets?.find(item => item.properties.sheetId === ledger?.sheetId));
  const ledgerHeader = ledgerRows[0]?.values ?? [];
  if (ledgerHeader.length && !deletedHeader.every((label, index) => ledgerHeader[index] === label)) {
    throw new Error(`Unexpected header in ${deletedTab}.`);
  }
  const deleted = new Set(ledgerRows.slice(1).filter(row => isDeleted(row.values[1])).map(row => normalizeBidNumber(row.values[0])));
  return { rows: sheetRows(sheet), register, ledger, ledgerHeader, deleted, properties, options };
}

export async function readGoogleSheet() {
  if (appsScriptEnabled) {
    const result = await callAppsScript("read", sheetId, sheetGid);
    if (!Array.isArray(result.rows) || !Array.isArray(result.deleted)) throw new Error("Apps Script returned an invalid tender register.");
    return { rows: result.rows, deleted: new Set(result.deleted.map(normalizeBidNumber)), assignments: result.assignments,
      assignees: Array.isArray(result.assignees) ? result.assignees : [] };
  }
  const { rows, deleted } = await readRegister();
  return { rows, deleted };
}

export async function assignGoogleTender(id, assignee) {
  const result = await callAppsScript("assign", sheetId, sheetGid, id, { assignee });
  if (!result.ok) return null;
  if (result.id !== id || result.assignee !== assignee) throw new Error("Apps Script did not confirm the assignment.");
  return { id, assignee };
}

export async function googleFavorites(loadSeed, change) {
  try {
    const options = { saved: change?.saved };
    let result = await callAppsScript("favorites", sheetId, sheetGid, change?.id, options);
    if (result.needsSeed) {
      result = await callAppsScript("favorites", sheetId, sheetGid, change?.id, { ...options, seed: await loadSeed() });
    }
    if (!Array.isArray(result.favorites)) throw new Error("Invalid Google Sheets favorites response.");
    return result.favorites.map(normalizeBidNumber).filter(Boolean);
  } catch (error) {
    if (error.code === "APPS_SCRIPT" && error.reason === "BAD_REQUEST") {
      throw Object.assign(new Error("Update the GeMApi Apps Script deployment to use Google Sheets favorites."), { code: "APPS_SCRIPT" });
    }
    throw error;
  }
}

function columnLetter(index) {
  let letters = "";
  for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
    letters = String.fromCharCode(65 + (number - 1) % 26) + letters;
  }
  return letters;
}

function markerRequests(register, rows, headerIndex, bidColumn) {
  if (rows[headerIndex].values.includes(markerHeader)) return [];
  // Keep the marker outside the columns regenerated by the GeM importer.
  const column = rows.reduce((width, row) => Math.max(width, row.values.length), 23);
  const columnCount = register.gridProperties.columnCount;
  const requests = [];
  if (column >= columnCount) requests.push({ appendDimension: { sheetId: sheetGid, dimension: "COLUMNS", length: column - columnCount + 1 } });

  const letter = columnLetter(bidColumn);
  const bids = `$${letter}$${headerIndex + 2}:$${letter}`;
  // The formula follows the bid number even when the watcher rewrites or sorts the rows.
  const formulaValue = `={"${markerHeader}";ARRAYFORMULA(IF(${bids}="","",IF(COUNTIF(${quoteTitle(deletedTab)}!$A$2:$A,${bids})>0,"Yes","")))}`;
  requests.push({ updateCells: {
    start: { sheetId: sheetGid, rowIndex: headerIndex, columnIndex: column },
    rows: [{ values: [{ userEnteredValue: { formulaValue } }] }], fields: "userEnteredValue",
  } });
  return requests;
}

const stringRow = values => ({ values: values.map(stringValue => ({ userEnteredValue: { stringValue } })) });

export async function markGoogleTenderDeleted(id) {
  if (!googleWriteEnabled) throw new Error("Google Sheets writes are disabled.");
  if (appsScriptEnabled) return (await callAppsScript("delete", sheetId, sheetGid, id)).ok === true;
  const { rows, register, ledger, ledgerHeader, deleted, properties, options } = await readRegister();
  const headerIndex = rows.findIndex(row => row.values.some(value => String(value).trim().toLowerCase() === "bid number"));
  if (headerIndex < 0) throw new Error('The tender sheet needs a "Bid number" header.');
  const bidColumn = rows[headerIndex].values.findIndex(value => String(value).trim().toLowerCase() === "bid number");
  if (!rows.slice(headerIndex + 1).some(row => normalizeBidNumber(row.values[bidColumn]) === id)) return false;

  const requests = [];
  const ledgerId = ledger?.sheetId ?? Math.max(...properties.map(sheet => sheet.sheetId)) + 1;
  if (!ledger) requests.push({ addSheet: { properties: { sheetId: ledgerId, title: deletedTab, gridProperties: { rowCount: 100, columnCount: 3, frozenRowCount: 1 } } } });
  if (!deleted.has(id)) {
    const entries = ledgerHeader.length ? [] : [stringRow(deletedHeader)];
    entries.push(stringRow([id, "Yes", new Date().toISOString()]));
    requests.push({ appendCells: { sheetId: ledgerId, rows: entries, fields: "userEnteredValue" } });
  }
  requests.push(...markerRequests(register, rows, headerIndex, bidColumn));
  if (requests.length) {
    await googleJson(`${sheetsUrl}:batchUpdate`, {
      method: "POST", headers: { ...options.headers, "Content-Type": "application/json" }, body: JSON.stringify({ requests }),
    });
  }
  return true;
}
