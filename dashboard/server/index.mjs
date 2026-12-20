import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appsScriptEnabled } from "./apps-script.mjs";
import { assignGoogleTender, googleEnabled, googleFavorites, googleLoadWarning, googleWriteEnabled, markGoogleTenderDeleted, readGoogleSheet, sheetUrl } from "./google.mjs";
import { localTenderSource } from "./local-data.mjs";
import { normalizeBidNumber, normalizeTenders, specificationUrls } from "./tenders.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const dataDir = resolve(process.env.DATA_DIR || join(root, "data"));
const favoritesPath = join(dataDir, "favorites.json");
const deletedPath = join(dataDir, "deleted-tenders.json");
const specificationsPath = join(dataDir, "specification-links.json");
const readLocalTenders = localTenderSource(root, dataDir, process.env.GEM_WORKBOOK_PATH);
const dist = resolve(root, "dist");
const dev = process.argv.includes("--dev");
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "127.0.0.1";
const mimeTypes = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const digest = value => createHash("sha256").update(value).digest();
const password = process.env.DASHBOARD_PASSWORD;
const credentials = password && digest(`${process.env.DASHBOARD_USER || "gem"}:${password}`);
const vite = dev ? await (await import("vite")).createServer({
  root,
  appType: "spa",
  esbuild: { jsx: "automatic" },
  server: {
    middlewareMode: true,
    hmr: false,
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/*.{xlsx,xls}", "**/data/**"] },
  },
}) : null;

let liveCache;
let liveRefresh;
let favoriteWrites = Promise.resolve();
let googleQueue = Promise.resolve();
let deletedCache;

function queueGoogle(task) {
  const result = googleQueue.then(task);
  googleQueue = result.catch(() => {});
  return result;
}

async function readDeletedCache() {
  if (deletedCache) return deletedCache;
  try {
    const stored = JSON.parse(await readFile(deletedPath, "utf8"));
    deletedCache ??= new Set(stored.sheetUrl === sheetUrl && Array.isArray(stored.ids) ? stored.ids : []);
  } catch (error) {
    if (error.code !== "ENOENT") console.error("GeM deletion cache could not be read:", error.message);
    deletedCache ??= new Set();
  }
  return deletedCache;
}

async function saveDeletedCache(deleted) {
  const previous = await readDeletedCache();
  deletedCache = deleted;
  if (previous.size === deleted.size && [...previous].every(id => deleted.has(id))) return;
  try {
    await mkdir(dataDir, { recursive: true });
    const temporary = `${deletedPath}.tmp`;
    await writeFile(temporary, JSON.stringify({ sheetUrl, ids: [...deleted] }), { mode: 0o600 });
    await rename(temporary, deletedPath);
  } catch (error) {
    console.error("GeM deletion cache could not be saved:", error.message);
  }
}

async function localTenders() {
  const [local, deleted] = await Promise.all([readLocalTenders(), readDeletedCache()]);
  return { ...local, tenders: local.tenders.filter(row => !deleted.has(row.id)) };
}

async function withSpecificationLinks(payload) {
  if (payload.tenders.every(row => row.specifications.length)) return payload;
  try {
    const links = JSON.parse(await readFile(specificationsPath, "utf8"));
    return { ...payload, tenders: payload.tenders.map(row => {
      const saved = links?.[row.id];
      if (row.specifications.length || !Array.isArray(saved)) return row;
      return { ...row, specifications: specificationUrls(...saved) };
    }) };
  } catch (error) {
    if (error.code !== "ENOENT") console.error("GeM specification links could not be read:", error.code || error.name);
    return payload;
  }
}

async function tenders(force) {
  if (googleEnabled) {
    if (!force && liveCache && Date.now() - Date.parse(liveCache.source.updatedAt) < 60_000) return liveCache;
    try {
      liveRefresh ??= queueGoogle(async () => {
        const { rows, deleted, assignments, assignees = [] } = await readGoogleSheet();
        const visible = normalizeTenders(rows).filter(row => !deleted.has(row.id)).map(row => ({ ...row, assignee: assignments?.[row.id] ?? "" }));
        await saveDeletedCache(deleted);
        liveCache = { tenders: visible, assignees, source: { type: "google", name: "Google Sheets", updatedAt: new Date().toISOString() }, canDelete: googleWriteEnabled };
        return liveCache;
      }).finally(() => { liveRefresh = undefined; });
      return await liveRefresh;
    } catch (error) {
      console.error("GeM Google Sheets refresh failed:", error.message);
      const warning = googleLoadWarning(error);
      if (liveCache) return { ...liveCache, warning: `${warning} Showing the last available data.`, canDelete: false };
      const local = await localTenders();
      if (local.source) return { ...local, warning: [warning, "Showing the local Excel data.", local.warning].filter(Boolean).join(" ") };
      return { tenders: [], source: null, warning };
    }
  }
  return localTenders();
}

async function localFavorites() {
  try {
    return JSON.parse(await readFile(favoritesPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return [];
  }
}

function sheetFavorites(change) {
  return queueGoogle(() => googleFavorites(localFavorites, change));
}

function setFavorite(id, saved) {
  const write = favoriteWrites.then(async () => {
    if (appsScriptEnabled) return sheetFavorites({ id, saved });
    const ids = new Set(await localFavorites());
    if (saved) ids.add(id);
    else ids.delete(id);
    const result = [...ids];
    await mkdir(dataDir, { recursive: true });
    const temporary = `${favoritesPath}.tmp`;
    await writeFile(temporary, JSON.stringify(result), { mode: 0o600 });
    await rename(temporary, favoritesPath);
    return result;
  });
  favoriteWrites = write.catch(() => {});
  return write;
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req, res) {
  if (!/^application\/json\b/i.test(req.headers["content-type"] || "") || req.headers["sec-fetch-site"] === "cross-site") {
    json(res, 415, { error: "Send a same-site JSON request." });
    return;
  }
  let body = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1024) {
      json(res, 413, { error: "Request is too large." });
      return;
    }
  }
  try { return JSON.parse(body); } catch { json(res, 400, { error: "Invalid JSON." }); }
}

async function favoriteRequest(req, res) {
  const change = await readJson(req, res);
  if (res.writableEnded) return;
  const id = typeof change?.id === "string" && normalizeBidNumber(change.id);
  if (!id || typeof change.saved !== "boolean") {
    return json(res, 400, { error: "Choose a tender and favorite state." });
  }
  if (change.saved) {
    const available = await tenders(false);
    if (!available.tenders.some(row => row.id === id)) return json(res, 404, { error: "Tender could not be found." });
  }
  try {
    return json(res, 200, { favorites: await setFavorite(id, change.saved) });
  } catch (error) {
    if (!appsScriptEnabled) throw error;
    return json(res, 502, { error: googleLoadWarning(error) });
  }
}

async function assignmentRequest(req, res) {
  const change = await readJson(req, res);
  if (res.writableEnded) return;
  const id = typeof change?.id === "string" && normalizeBidNumber(change.id);
  if (!id || typeof change.assignee !== "string") return json(res, 400, { error: "Choose a tender and assignee." });
  if (!appsScriptEnabled) return json(res, 409, { error: "Connect Apps Script to save tender assignments." });

  try {
    const result = await queueGoogle(async () => {
      const assignment = await assignGoogleTender(id, change.assignee);
      if (assignment && liveCache) {
        liveCache = { ...liveCache, tenders: liveCache.tenders.map(row => row.id === id ? { ...row, assignee: assignment.assignee } : row) };
      }
      return assignment;
    });
    if (!result) return json(res, 404, { error: "This bid number could not be found in Google Sheets." });
    return json(res, 200, result);
  } catch (error) {
    if (["INVALID_ASSIGNEE", "INVALID_BID"].includes(error.reason)) return json(res, 400, { error: error.message });
    return json(res, 502, { error: googleLoadWarning(error) });
  }
}

async function deleteRequest(req, res) {
  const change = await readJson(req, res);
  if (res.writableEnded) return;
  const id = typeof change?.id === "string" && normalizeBidNumber(change.id);
  if (!id || id.length > 80) return json(res, 400, { error: "Choose a tender to delete." });
  if (!googleWriteEnabled) return json(res, 409, { error: "Enable Google Sheets editing before deleting tenders." });

  try {
    const marked = await queueGoogle(async () => {
      if (!await markGoogleTenderDeleted(id)) return false;
      await saveDeletedCache(new Set(await readDeletedCache()).add(id));
      if (liveCache) liveCache = { ...liveCache, tenders: liveCache.tenders.filter(row => row.id !== id) };
      return true;
    });
    if (!marked) return json(res, 404, { error: "This bid number could not be found in Google Sheets." });
    return json(res, 200, { id });
  } catch (error) {
    console.error("GeM Google Sheets deletion failed:", error.message);
    if (error.code === "APPS_SCRIPT" && error.reason) return json(res, 502, { error: error.message });
    if ([401, 403].includes(error.status)) return json(res, 403, { error: "Google Sheets denied the update. Check that the service account has Editor access." });
    return json(res, 502, { error: "Could not confirm the deletion mark in Google Sheets. Refresh data before trying again." });
  }
}

async function serve(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/health" && (req.method === "GET" || req.method === "HEAD")) {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(req.method === "HEAD" ? undefined : "OK");
  }
  if (credentials && (!req.headers.authorization?.startsWith("Basic ") || !timingSafeEqual(
    credentials, digest(Buffer.from(req.headers.authorization.slice(6), "base64")),
  ))) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="GeM Tenders", charset="UTF-8"', "Cache-Control": "no-store" });
    return res.end("Dashboard sign-in required.");
  }
  if (url.pathname === "/api/tenders" && req.method === "GET") {
    const payload = await withSpecificationLinks(await tenders(url.searchParams.has("refresh")));
    return json(res, 200, { ...payload, sheetUrl });
  }
  if (url.pathname === "/api/tenders/mark-deleted" && req.method === "POST") return deleteRequest(req, res);
  if (url.pathname === "/api/tenders/assignment" && req.method === "PATCH") return assignmentRequest(req, res);
  if (url.pathname === "/api/favorites" && req.method === "GET") {
    await favoriteWrites;
    if (!appsScriptEnabled) return json(res, 200, { favorites: await localFavorites() });
    try {
      return json(res, 200, { favorites: await sheetFavorites() });
    } catch (error) {
      return json(res, 502, { error: googleLoadWarning(error) });
    }
  }
  if (url.pathname === "/api/favorites" && req.method === "PATCH") return favoriteRequest(req, res);
  if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "Endpoint could not be found." });
  if (vite) return vite.middlewares(req, res);
  if (!["GET", "HEAD"].includes(req.method)) return json(res, 405, { error: "Method is unavailable." });
  const asset = url.pathname.match(/^\/assets\/[a-zA-Z0-9_.-]+$/);
  if (!asset && url.pathname !== "/") return json(res, 404, { error: "Page could not be found." });
  const file = asset ? join(dist, url.pathname) : join(dist, "index.html");
  const content = await readFile(file).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!content) return json(res, 404, { error: asset ? "Asset could not be found." : "Build the dashboard with npm run build first." });
  res.writeHead(200, {
    "Content-Type": `${mimeTypes[extname(file)] || "application/octet-stream"}`,
    "Cache-Control": asset ? "public, max-age=31536000, immutable" : "no-store",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  });
  return res.end(req.method === "HEAD" ? undefined : content);
}

createServer((req, res) => {
  serve(req, res).catch(error => {
    console.error("Dashboard request failed:", error.message);
    if (!res.headersSent) json(res, 500, { error: "The dashboard could not complete this request." });
    else res.end();
  });
}).listen(port, host, () => console.log(`GeM Dashboard: http://${host}:${port}`));
