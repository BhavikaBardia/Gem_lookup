"""Watch a folder for GeM PDFs and refresh a sortable Excel register."""

import argparse
from collections import defaultdict
from contextlib import contextmanager
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

from gem_tender_pdf import EXTRACTION_VERSION, extract_pdf


PROJECT = Path(__file__).resolve().parent
BUNDLE = Path.home() / ".cache/codex-runtimes/codex-primary-runtime/dependencies/node"
WORKBOOK_VERSION = 3
BID_DETAIL_KEYS = (
    "opening_date", "validity_days", "bid_type", "evaluation", "epbg_required",
    "epbg_percent", "inspection_required", "payment_days", "payment_terms", "seller_documents",
    "mse_relaxation", "startup_relaxation", "mse_preference", "mii_preference",
    "extension_days", "extension_count", "extension_min_bids",
)


@contextmanager
def export_lock(path):
    with path.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Another importer is already using this workbook.")
        yield


def save_json(path, data):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as file:
        temp = Path(file.name)
        try:
            json.dump(data, file, ensure_ascii=False)
            file.flush()
            os.fsync(file.fileno())
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)


def file_signature(path):
    status = path.stat()
    return [status.st_size, status.st_mtime_ns]


def import_folder(roots, state, previous, watch):
    observed = {}
    errors = {}
    changed = False
    for root in roots:
        if not root.is_dir():
            errors[str(root)] = "Watched folder unavailable"
            continue
        for path in sorted(root.rglob("*")):
            if path.suffix.casefold() != ".pdf" or path.is_symlink() or not path.is_file():
                continue
            name = str(path)
            if name in observed:
                continue
            try:
                observed[name] = signature = file_signature(path)
                entry = state["files"].get(name, {})
                indexed = state["documents"].get(entry.get("hash"), {})
                if signature == entry.get("signature") and indexed.get("version") == EXTRACTION_VERSION:
                    continue
                if watch and signature != previous.get(name):
                    if name in state["errors"]:
                        errors[name] = state["errors"][name]
                    continue
                data = path.read_bytes()
                if signature != file_signature(path):
                    if name in state["errors"]:
                        errors[name] = state["errors"][name]
                    continue
                digest = sha256(data).hexdigest()
                saved = state["documents"].get(digest, {})
                if saved.get("version") != EXTRACTION_VERSION:
                    record = extract_pdf(data, path.name)
                    record["paths"] = saved.get("paths", [])
                    record["imported_ns"] = saved.get("imported_ns", time.time_ns())
                    state["documents"][digest] = record
                    print(f"Imported {path.name}", flush=True)
                paths = state["documents"][digest]["paths"]
                if name not in paths:
                    paths.append(name)
                state["files"][name] = {"signature": signature, "hash": digest}
                changed = True
            except Exception as error:
                # A partially synced or locked file can succeed on a later poll.
                errors[name] = f"{type(error).__name__}: {error}"[:350]
    if errors != state.get("errors", {}):
        for name, error in errors.items():
            if state.get("errors", {}).get(name) != error:
                print(f"Check {name}: {error}", file=sys.stderr, flush=True)
        state["errors"] = errors
        changed = True
    availability = sorted(name for name, entry in state["files"].items()
                          if observed.get(name) == entry["signature"])
    if availability != state.get("available", []):
        state["available"] = availability
        changed = True
    return observed, changed


def doc_link(document, state):
    for name in document["paths"]:
        entry = state["files"].get(name, {})
        try:
            current = file_signature(Path(name))
        except OSError:
            continue
        if entry.get("hash") == document["digest"] and current == entry.get("signature"):
            return {"link": Path(name).as_uri(), "label": Path(name).name}
    return Path(document["paths"][0]).name


def workbook_data(state):
    grouped = defaultdict(list)
    documents, reviews, tenders, items = [], [], [], []
    detail_rows, delivery_rows = [], []
    for digest, record in state["documents"].items():
        doc = {**record, "digest": digest}
        tender = doc["tender"]
        source = doc_link(doc, state)
        name = source["label"] if isinstance(source, dict) else source
        local_issue = "" if isinstance(source, dict) else "Source moved, changed or unavailable"
        documents.append([tender, doc["kind"], name, None, source, local_issue])
        if tender and doc["kind"] == "Bid document":
            grouped[tender].append(doc)
        for link in doc["links"]:
            url = link["url"]
            documents.append([tender, "PDF link" if url else "File reference", link["label"], link["page"],
                              {"link": url, "label": "Open link"} if url else None,
                              "From " + name if url else "No URL in PDF · " + name])
        for issue in [*doc["issues"], local_issue]:
            if issue:
                reviews.append([tender, issue, source])

    related = {row[0] for row in documents if row[1] == "Corrigendum"}
    for tender, versions in grouped.items():
        doc = max(versions, key=lambda d: (d.get("document_date") or "", d["imported_ns"]))
        source = doc_link(doc, state)
        flags = list(doc["issues"])
        if not isinstance(source, dict):
            flags.append("Source moved, changed or unavailable")
        if len(versions) > 1:
            flags.append("Multiple bid PDFs; confirm selected version")
        if tender in related:
            flags.append("Corrigendum available; check Documents")
        oem = doc.get("oem", "Check documents")
        oem_evidence = doc.get("oem_evidence", "")
        if oem == "Check documents":
            flags.append("Check OEM authorization in bid terms and attachments")
        start = doc.get("start_date")
        start_source = source if start else None
        if not start and (reported := state.get("reported_starts", {}).get(tender)):
            start = reported["date"]
            start_source = {"link": reported["url"], "label": reported["label"]}
        for flag in flags[len(doc["issues"]):]:
            if isinstance(source, dict) or flag != "Source moved, changed or unavailable":
                reviews.append([tender, flag, source])
        tenders.append([
            tender, doc.get("category"), doc["customer"], doc["item"], doc.get("quantity"),
            doc["emd"], doc.get("emd_amount"), doc["ra"], oem, start, doc.get("deadline"),
            source, " · ".join(flags), doc.get("similar_category"), doc.get("ministry"),
            doc.get("department"), doc.get("office"), doc.get("document_date"), start_source, oem_evidence,
            ", ".join(f"{key.replace('_', ' ')} p.{page}" for key, page in doc["pages"].items()
                      if key not in BID_DETAIL_KEYS),
        ])
        if any(key in doc for key in BID_DETAIL_KEYS):
            pages = ", ".join(f"{key.replace('_', ' ')} p.{doc['pages'][key]}"
                              for key in BID_DETAIL_KEYS if key in doc["pages"])
            detail_rows.append([tender, *(doc.get(key) for key in BID_DETAIL_KEYS), source, pages])
        for row in doc["items"]:
            items.append([tender, row["item"], row["quantity"], row["page"], source, row.get("unit")])
        for row in doc.get("deliveries", []):
            delivery_rows.append([tender, row["address"], row["quantity"], row["days"],
                                  row["officer"], row["page"], source])

    for tender in related - grouped.keys():
        reviews.append([tender, "Corrigendum received; add the main bid PDF", None])
    for name, message in state["errors"].items():
        path = Path(name)
        reviews.append(["", "Could not read: " + message, {"link": path.as_uri(), "label": path.name}])
    tenders.sort(key=lambda row: (row[9] or row[17] or "", row[0]), reverse=True)
    documents.sort(key=lambda row: (row[0], row[1], row[2]))
    return {
        "Tenders": tenders, "Items": items, "Delivery": delivery_rows,
        "Bid Details": detail_rows, "Documents": documents, "Review": reviews,
    }


def write_workbook(path, state, work_dir):
    node = os.environ.get("GEM_NODE")
    if not node:
        configured = BUNDLE / "bin" / "node"
        node = str(configured) if configured.is_file() else shutil.which("node")
    if not node:
        raise RuntimeError("Node.js and the Codex workbook runtime are required")
    with tempfile.TemporaryDirectory(prefix="gem-export-", dir=work_dir) as directory:
        temp = Path(directory)
        data = temp / "data.json"
        book = temp / "tenders.xlsx"
        data.write_text(json.dumps(workbook_data(state), ensure_ascii=False), encoding="utf-8")
        subprocess.run([node, str(PROJECT / "write_workbook.mjs"), str(data), str(book)], check=True)
        os.replace(book, path)


def run(args):
    roots = list(dict.fromkeys(path.expanduser().resolve() for path in args.folder))
    workbook = args.output.expanduser().resolve()
    if workbook.suffix.casefold() != ".xlsx":
        raise SystemExit("Choose an output filename ending in .xlsx.")
    if args.interval < 2:
        raise SystemExit("Set the polling interval to at least 2 seconds.")
    if roots == [PROJECT / "Tender Inbox"]:
        roots[0].mkdir(exist_ok=True)
    for root in roots:
        if not root.is_dir():
            raise SystemExit(f"Folder does not exist: {root}")
    workbook.parent.mkdir(exist_ok=True, parents=True)
    work_dir = workbook.parent / f".{workbook.stem}.gem-state"
    work_dir.mkdir(exist_ok=True)
    state_path = work_dir / "state.json"
    with export_lock(work_dir / "watcher.lock"):
        if state_path.is_file():
            state = json.loads(state_path.read_text(encoding="utf-8"))
        else:
            if workbook.exists():
                raise SystemExit(f"Choose a new output path. An existing workbook is at {workbook}")
            state = {"files": {}, "documents": {}, "errors": {}, "pending": True}
            save_json(state_path, state)
        previous = {}
        print("Watching " + ", ".join(map(str, roots)) if args.watch else "Scanning " + ", ".join(map(str, roots)),
              flush=True)
        while True:
            previous, changed = import_folder(roots, state, previous, args.watch)
            if changed:
                state["pending"] = True
                save_json(state_path, state)
            if state["pending"] or state.get("workbook_version") != WORKBOOK_VERSION or not workbook.is_file():
                try:
                    write_workbook(workbook, state, work_dir)
                except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
                    print(f"Workbook refresh failed: {error}", file=sys.stderr, flush=True)
                    if not args.watch:
                        return 1
                else:
                    state["pending"] = False
                    state["workbook_version"] = WORKBOOK_VERSION
                    save_json(state_path, state)
                    print(f"Updated {workbook}", flush=True)
            if not args.watch:
                return 0
            time.sleep(args.interval)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--folder", action="append", type=Path, help="Watch this folder and its subfolders. Repeat for more folders.")
    parser.add_argument("--output", type=Path, default=PROJECT / "GeM Tenders.xlsx")
    parser.add_argument("--watch", action="store_true", help="Keep watching for new or changed PDFs.")
    parser.add_argument("--interval", type=int, default=15, help="Seconds between scans in watch mode.")
    args = parser.parse_args()
    args.folder = args.folder or [PROJECT / "Tender Inbox"]
    try:
        raise SystemExit(run(args))
    except KeyboardInterrupt:
        print("\nStopped the folder watcher.")
