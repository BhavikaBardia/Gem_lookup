import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { googleEnabled, readGoogleSheet, sheetUrl } from "./google.mjs";
import { normalizeTenders } from "./tenders.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const dataDir = resolve(process.env.DATA_DIR || join(root, "data"));
const snapshotPath = join(dataDir, "tenders.json");
const favoritesPath = join(dataDir, "favorites.json");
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
  server: { middlewareMode: true, hmr: false },
}) : null;

let liveCache;
let liveRefresh;
let snapshotCache;
let favoriteWrites = Promise.resolve();

async function snapshot() {
  const file = await stat(snapshotPath);
  if (snapshotCache?.mtime === file.mtimeMs) return snapshotCache.payload;
  const { name, sheet, sheets } = JSON.parse(await readFile(snapshotPath, "utf8"));
  const payload = { tenders: normalizeTenders(sheets[sheet], sheets), source: { type: "excel", name, updatedAt: file.mtime.toISOString() } };
  snapshotCache = { mtime: file.mtimeMs, payload };
  return payload;
}

async function tenders(force) {
  if (googleEnabled) {
    if (!force && liveCache && Date.now() - Date.parse(liveCache.source.updatedAt) < 60_000) return liveCache;
    try {
      liveRefresh ??= readGoogleSheet().then(rows => {
        liveCache = { tenders: normalizeTenders(rows), source: { type: "google", name: "Google Sheets", updatedAt: new Date().toISOString() } };
        return liveCache;
      }).finally(() => { liveRefresh = undefined; });
      return await liveRefresh;
    } catch (error) {
      console.error("GeM Google Sheets refresh failed:", error.message);
      const warning = "Google Sheets is unavailable. Showing the last available data.";
      if (liveCache) return { ...liveCache, warning };
      const local = await snapshot().catch(error => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (local) return { ...local, warning };
      return { tenders: [], source: null, warning: "Google Sheets is unavailable. Check the service account's access and try again." };
    }
  }
  try {
    return await snapshot();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { tenders: [], source: null, warning: "No workbook has been imported. Follow the dashboard setup guide to load your tenders." };
  }
}

async function favorites() {
  try {
    return JSON.parse(await readFile(favoritesPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return [];
  }
}

function setFavorite(id, saved) {
  const write = favoriteWrites.then(async () => {
    const ids = new Set(await favorites());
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

async function favoriteRequest(req, res) {
  if (!/^application\/json\b/i.test(req.headers["content-type"] || "") || req.headers["sec-fetch-site"] === "cross-site") {
    return json(res, 415, { error: "Send a same-site JSON request." });
  }
  let body = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1024) return json(res, 413, { error: "Request is too large." });
  }
  let change;
  try { change = JSON.parse(body); } catch { return json(res, 400, { error: "Invalid JSON." }); }
  if (typeof change?.id !== "string" || typeof change.saved !== "boolean") {
    return json(res, 400, { error: "Choose a tender and favorite state." });
  }
  const available = await tenders(false);
  if (!available.tenders.some(row => row.id === change.id)) return json(res, 404, { error: "Tender could not be found." });
  return json(res, 200, { favorites: await setFavorite(change.id, change.saved) });
}

async function serve(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  if (credentials && (!req.headers.authorization?.startsWith("Basic ") || !timingSafeEqual(
    credentials, digest(Buffer.from(req.headers.authorization.slice(6), "base64")),
  ))) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="GeM Tenders", charset="UTF-8"', "Cache-Control": "no-store" });
    return res.end("Dashboard sign-in required.");
  }
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/tenders" && req.method === "GET") {
    return json(res, 200, { ...(await tenders(url.searchParams.has("refresh"))), sheetUrl });
  }
  if (url.pathname === "/api/favorites" && req.method === "GET") return json(res, 200, { favorites: await favorites() });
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
