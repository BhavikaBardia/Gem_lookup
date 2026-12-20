const endpoint = process.env.GEM_APPS_SCRIPT_URL;
const token = process.env.GEM_APPS_SCRIPT_TOKEN;

export const appsScriptEnabled = Boolean(endpoint || token);

const messages = {
  CONFIG: "Set GEM_APPS_SCRIPT_URL to the deployed Apps Script /exec URL and set the same token in Render and Script properties.",
  ACCESS: "Check the Apps Script web app deployment and its access settings.",
  UNAUTHORIZED: "The Apps Script token does not match. Check GEM_APPS_SCRIPT_TOKEN in Render and Script properties.",
  NOT_CONFIGURED: "Set GEM_SPREADSHEET_ID in Apps Script Script properties.",
  WRONG_REGISTER: "The Apps Script deployment points to a different spreadsheet or tab. Check the configured IDs.",
  INVALID_BID: "Choose a valid GeM bid number.",
  INVALID_ASSIGNEE: "Choose an assignee from the list.",
  REGISTER_MISSING: 'The Apps Script spreadsheet needs a "GeM Tenders" tab with a "Bid number" column.',
  BUSY: "The GeM PDF watcher is updating the sheet. Refresh again when it finishes.",
};

function scriptError(reason) {
  return Object.assign(new Error(messages[reason] || "Apps Script could not complete the Google Sheets request."), { code: "APPS_SCRIPT", reason });
}

export async function callAppsScript(action, sheetId, sheetGid, id, options) {
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint ?? "") || !token || token.length < 32) {
    throw scriptError("CONFIG");
  }
  const signal = AbortSignal.timeout(20_000);
  let response = await fetch(endpoint, {
    method: "POST", redirect: "manual", signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...options, token, action, spreadsheetId: sheetId, sheetGid, id }),
  });
  if ([302, 303].includes(response.status)) {
    const target = new URL(response.headers.get("Location") || "", endpoint);
    if (target.protocol !== "https:" || target.host !== "script.googleusercontent.com") throw scriptError("ACCESS");
    response = await fetch(target, { method: "GET", redirect: "error", signal });
  }
  const result = response.ok ? await response.json().catch(() => null) : null;
  if (!result) throw scriptError("ACCESS");
  if (result.ok !== true && result.code !== "NOT_FOUND") throw scriptError(result.code);
  return result;
}
