"""Create the dashboard's local data snapshot from a GeM Excel export."""

import argparse
import json
import re
from datetime import date, datetime
from pathlib import Path

from openpyxl import load_workbook


def cell_value(cell):
    value = cell.value
    if isinstance(value, datetime):
        if not re.search(r"[hs]", cell.number_format, re.IGNORECASE):
            return value.date().isoformat()
        return value.isoformat(timespec="seconds")
    if isinstance(value, date):
        return value.isoformat()
    return value


def links_for(cells):
    links = []
    for cell in cells:
        formula_link = re.match(r'^=HYPERLINK\("((?:[^"]|"")+)"\s*[,;]', str(cell.value), re.I)
        url = cell.hyperlink.target if cell.hyperlink else None
        if formula_link:
            url = formula_link[1].replace('""', '"')
        links.append(url if url and url.startswith(("https://", "http://")) else None)
    return links


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path)
    parser.add_argument("--output", type=Path, default=Path(__file__).parent / "data" / "tenders.json")
    args = parser.parse_args()
    workbook = load_workbook(args.workbook, data_only=True)
    formulas = load_workbook(args.workbook, data_only=False)
    sheet = next((name for name in ("GeM Tenders", "Tenders") if name in workbook), None)
    if sheet is None:
        parser.error('expected a "Tenders" or "GeM Tenders" worksheet')

    sheets = {}
    for name in (sheet, "Bid Details", "Documents"):
        if name not in workbook:
            continue
        sheets[name] = [
            {"values": [cell_value(cell) for cell in values], "links": links_for(raw)}
            for values, raw in zip(workbook[name].iter_rows(), formulas[name].iter_rows())
        ]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    snapshot = {"name": args.workbook.name, "sheet": sheet, "sheets": sheets}
    temporary = args.output.with_suffix(".tmp")
    temporary.write_text(json.dumps(snapshot, ensure_ascii=False), encoding="utf-8")
    temporary.replace(args.output)
    print(f"Imported {sheet} from {args.workbook.name} into {args.output}")


if __name__ == "__main__":
    main()
