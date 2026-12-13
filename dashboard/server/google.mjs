import { sign } from "node:crypto";
import { readFile } from "node:fs/promises";

export const sheetId = process.env.GOOGLE_SHEET_ID || "1Q1tYUHIaeKAd5ZLGbjxaYyp2vtqw2uTONwXGtDDsjTY";
export const sheetGid = Number(process.env.GOOGLE_SHEET_GID ?? 279476442);
export const sheetUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/edit#gid=${sheetGid}`;
export const googleEnabled = Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_APPLICATION_CREDENTIALS);

const tokenUrl = "https://oauth2.googleapis.com/token";
let token;

async function googleJson(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error(`Google returned HTTP ${response.status}`);
  return response.json();
}

async function accessToken() {
  if (token?.expiresAt > Date.now() + 60_000) return token.value;
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || await readFile(process.env.GOOGLE_APPLICATION_CREDENTIALS, "utf8");
  const account = JSON.parse(raw);
  if (!account.client_email || !account.private_key) throw new Error("Invalid Google service account configuration");
  const now = Math.floor(Date.now() / 1000);
  const encode = object => Buffer.from(JSON.stringify(object)).toString("base64url");
  const header = encode({ alg: "RS256", typ: "JWT" });
  const claims = encode({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets.readonly",
    aud: tokenUrl,
    iat: now,
    exp: now + 3600,
  });
  const assertion = `${header}.${claims}`;
  const signature = sign("RSA-SHA256", Buffer.from(assertion), account.private_key).toString("base64url");
  const result = await googleJson(tokenUrl, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${assertion}.${signature}` }),
  });
  token = { value: result.access_token, expiresAt: Date.now() + result.expires_in * 1000 };
  return token.value;
}

function cellValue(cell) {
  const value = cell.effectiveValue;
  if (!value) return null;
  const format = cell.effectiveFormat?.numberFormat?.type;
  if (typeof value.numberValue === "number" && ["DATE", "DATE_TIME"].includes(format)) {
    const milliseconds = Date.UTC(1899, 11, 30) + Math.round(value.numberValue * 86400) * 1000;
    return new Date(milliseconds).toISOString().slice(0, format === "DATE" ? 10 : 19);
  }
  return value.stringValue ?? value.numberValue ?? value.boolValue ?? null;
}

export async function readGoogleSheet() {
  const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}`);
  const options = { headers: { Authorization: `Bearer ${await accessToken()}` } };
  url.searchParams.set("fields", "sheets(properties(sheetId,title))");
  const metadata = await googleJson(url, options);
  const title = metadata.sheets?.find(sheet => sheet.properties.sheetId === sheetGid)?.properties.title;
  if (!title) throw new Error("The configured Google tab could not be found");

  url.searchParams.set("ranges", `'${title.replaceAll("'", "''")}'!A:AZ`);
  url.searchParams.set("fields", "sheets(properties(sheetId),data(rowData(values(effectiveValue,effectiveFormat(numberFormat(type)),hyperlink))))");
  const spreadsheet = await googleJson(url, options);
  const sheet = spreadsheet.sheets?.find(item => item.properties.sheetId === sheetGid);
  if (!sheet) throw new Error("The configured Google tab could not be read");
  return (sheet.data?.[0]?.rowData ?? []).map(row => ({
    values: (row.values ?? []).map(cellValue),
    links: (row.values ?? []).map(cell => cell.hyperlink),
  }));
}
