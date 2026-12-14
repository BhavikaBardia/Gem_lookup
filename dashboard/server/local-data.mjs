import { readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { readExcelWorkbook } from "./excel.mjs";
import { normalizeTenders } from "./tenders.mjs";

async function fileInfo(path) {
  try {
    return await stat(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

export function localTenderSource(root, dataDir, workbookSetting) {
  const configuredPath = workbookSetting && resolve(workbookSetting);
  const workbookPath = configuredPath || join(dataDir, "tenders.xlsx");
  const watcherPath = resolve(root, "../GeM Tenders.xlsx");
  const snapshotPath = join(dataDir, "tenders.json");
  let workbookCache;
  let lastWorkbook;
  let snapshotCache;

  async function snapshot(file) {
    if (!file) return null;
    if (snapshotCache?.mtime === file.mtimeMs) return snapshotCache.payload;
    const { name, sheet, sheets } = JSON.parse(await readFile(snapshotPath, "utf8"));
    const payload = { tenders: normalizeTenders(sheets[sheet], sheets), source: { type: "excel", name, updatedAt: file.mtime.toISOString() } };
    snapshotCache = { mtime: file.mtimeMs, payload };
    return payload;
  }

  function workbook(path, file) {
    const version = [path, file.ino, file.size, file.mtimeMs, file.ctimeMs].join(":");
    if (workbookCache?.version === version) return workbookCache.result;
    const entry = { version };
    entry.result = readExcelWorkbook(path).then(({ sheet, sheets }) => {
      const payload = {
        tenders: normalizeTenders(sheets[sheet], sheets),
        source: { type: "workbook", name: basename(path), updatedAt: file.mtime.toISOString() },
      };
      if (workbookCache === entry) lastWorkbook = { path, payload };
      return payload;
    }).catch(error => {
      if (workbookCache === entry) workbookCache = undefined;
      throw error;
    });
    workbookCache = entry;
    return entry.result;
  }

  return async function readLocalTenders() {
    const [saved, direct] = await Promise.all([fileInfo(snapshotPath), fileInfo(workbookPath)]);
    let selected = direct && { path: workbookPath, file: direct };
    let warning;
    if (!selected && !configuredPath) {
      const watched = await fileInfo(watcherPath);
      if (watched && (!saved || watched.mtimeMs > saved.mtimeMs)) selected = { path: watcherPath, file: watched };
    }
    if (selected) {
      try {
        return await workbook(selected.path, selected.file);
      } catch (error) {
        console.error("GeM Excel refresh failed:", error.message);
        warning = `Could not read ${basename(selected.path)}. Check that it is a valid GeM workbook and refresh again.`;
        if (lastWorkbook?.path === selected.path) return { ...lastWorkbook.payload, warning };
      }
    } else if (configuredPath) {
      warning = `Could not find ${basename(configuredPath)}. Check GEM_WORKBOOK_PATH and refresh again.`;
      if (lastWorkbook?.path === configuredPath) return { ...lastWorkbook.payload, warning };
    }
    const fallback = await snapshot(saved);
    if (fallback) return { ...fallback, warning };
    return { tenders: [], source: null, warning: warning ?? "No tender source is configured on this server. Connect Google Sheets or supply data/tenders.xlsx." };
  };
}
