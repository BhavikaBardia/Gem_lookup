"""Extract labelled fields and source links from a GeM PDF."""

from datetime import datetime
from pathlib import Path
from urllib.parse import unquote, urlsplit
import io
import re
import shutil
import subprocess
import unicodedata

import pdfplumber


BID = re.compile(r"\bGEM\s*/\s*(\d{4})\s*/\s*(B|R)\s*/\s*(\d+)\b", re.I)
URL = re.compile(r'https?://[^\s<>"\u200b]+', re.I)
FILE_REFERENCE = re.compile(r"[\w()%-][\w().%-]*\.(?:pdf|xlsx?|csv|docx?|zip)\b", re.I)
EXTRACTION_VERSION = 3
FIELDS = {
    "ministry": r"Ministry\s*/\s*State Name|Ministry Name",
    "department": r"Department Name",
    "buyer": r"Organisation Name|Organization Name|Buyer Name",
    "office": r"Office Name",
    "category": r"Item Categor(?:y|ies)|GeM Category",
    "similar_category": r"Similar Categor(?:y|ies)",
    "item": r"Items? Description|BOQ Title|Items? Name|Service Description|Items",
    "quantity": r"Total Quantity",
    "emd_required": r"EMD Required|EMD Applicab(?:le|ility)|Bid Security Required",
    "emd_amount": r"EMD Amount(?:\s*\(\s*(?:in\s+)?(?:INR|Rs\.?)\s*\))?",
    "epbg_required": r"ePBG Required|Performance Bank Guarantee Required",
    "epbg_percent": r"ePBG Percentage\s*\(%\)(?:\s*\(%\))?",
    "ra_enabled": r"Bid\s*to\s*RA\s*enabled|Reverse Auction enabled|RA enabled",
    "oem_required": r"(?:OEM|Manufacturer(?:'s)?)\s+Authori[sz]ation(?:\s+(?:form|letter|certificate))?(?:\s+Required)?",
    "document_date": r"Dated",
    "start_date": r"Bid (?:Submission )?Start Date(?:\s*(?:/|and)\s*Time)?",
    "deadline": r"Bid End Date(?:\s*/\s*Time)?",
    "opening_date": r"Bid Opening Date(?:\s*/\s*Time)?",
    "validity_days": r"Bid Offer Validity(?:\s*\(From End Date\))?",
    "bid_type": r"Type of Bid|Bid Type",
    "evaluation": r"Evaluation Method",
    "inspection_required": r"Inspection Required(?:\s*\(By .*?\))?",
    "seller_documents": r"Documents? required from seller",
    "mse_relaxation": r"MSE (?:Exemption|Relaxation) for Years of Experience and Turnover",
    "startup_relaxation": r"Startup (?:Exemption|Relaxation) for Years of Experience and Turnover",
    "mse_preference": r"MSE Purchase Preference",
    "mii_preference": r"MII Purchase Preference",
    "payment_terms": r"Payment Timelines|Payment Terms",
    "extension_days": r"Number of days for which Bid would be auto-+extended",
    "extension_count": r"Number of Auto Extension count",
    "extension_min_bids": r"Minimum number of bids required to disable automatic bid extension",
}
BOOLEAN_FIELDS = {
    "emd_required", "epbg_required", "ra_enabled", "oem_required", "inspection_required",
    "mse_relaxation", "startup_relaxation", "mse_preference", "mii_preference",
}
NUMBER_FIELDS = {
    "quantity", "emd_amount", "epbg_percent", "validity_days", "delivery_days",
    "extension_days", "extension_count", "extension_min_bids",
}
FIELD_PATTERNS = {
    key: re.compile(r"(?:^|/\s*)(?:" + pattern + r")\s*[/:]?\s*$", re.I)
    for key, pattern in FIELDS.items()
}
INLINE_PATTERNS = {
    key: re.compile(r"^\s*(?:[^A-Za-z]*/\s*)?(?:" + pattern
                    + r")(?:\s*[/:]\s*|\s+|$)(.*?)\s*$", re.I)
    for key, pattern in FIELDS.items()
}
AMOUNT = re.compile(r"(?:₹|INR|Rs\.?)?\s*([0-9][\d,]*(?:\.\d{1,2})?)(?:\s*(?:/-|INR|Rs\.?))?", re.I)
YES_NO = re.compile(r"(Yes|No)\b(?:\s*\([^)]*\))?", re.I)
SECURITY_SECTION = re.compile(r"(?:^|/)\s*(EMD|ePBG) Details?\s*:?$", re.I)
SECTION_REQUIRED = re.compile(r"^Required\b\s*:?\s*(.*)$", re.I)
CID = re.compile(r"\(cid:\d+\)")
ITEM_HEADING = re.compile(r"^(.+?)\s*\(\s*([\d,.]+)\s*([A-Za-z][A-Za-z .-]{0,24})\s*\)$")
OEM_AUTHORIZATION = re.compile(
    r"\b(?:(?:OEM|Original Equipment Manufacturer|Manufacturer)(?:['’]s)?\s+"
    r"Authori[sz]ation(?:\s+(?:form|letter|certificate))?|"
    r"Authori[sz]ation(?:\s+(?:form|letter|certificate))?\s+from\s+(?:the\s+)?(?:OEM|manufacturer))\b",
    re.I,
)
OEM_CONDITION = re.compile(
    r"\b(?:if|when|where|wherever|only for|required for|in case of)\b[^.;]{0,110}"
    r"\b(?:resellers?|distributors?|dealers?|OEMs?|manufacturers?)\b",
    re.I,
)


def clean(value):
    if not value:
        return ""
    value = CID.sub("", unicodedata.normalize("NFKC", value))
    value = "".join(c for c in value if c.isspace() or not unicodedata.category(c).startswith("C"))
    return " ".join(value.split())


def bid_id(text):
    matches = {f"GEM/{year}/{kind.upper()}/{number}" for year, kind, number in BID.findall(text)}
    return next(iter(matches)) if len(matches) == 1 else ""


def date_value(raw, preserve_date_only=False):
    raw = re.sub(r"\s+(?:IST|UTC\+05:30)$", "", raw, flags=re.I)
    for layout in ("%d-%m-%Y %H:%M:%S", "%d-%m-%Y %H:%M", "%d-%m-%Y %I:%M %p",
                   "%d-%m-%Y", "%d/%m/%Y", "%Y-%m-%d"):
        try:
            parsed = datetime.strptime(raw, layout)
            if preserve_date_only and "%H" not in layout and "%I" not in layout:
                return parsed.date().isoformat()
            return parsed.isoformat(timespec="seconds")
        except ValueError:
            continue
    return ""


def field_value(key, raw):
    if not raw or raw.casefold() in {"na", "n/a", "none", "-", "--", "----"}:
        return None
    if key.endswith("_date") or key == "deadline":
        return date_value(raw, preserve_date_only=key == "start_date") or None
    if key in BOOLEAN_FIELDS:
        match = YES_NO.fullmatch(raw)
        return match[1].capitalize() if match else None
    if key in NUMBER_FIELDS:
        if key.endswith("_days"):
            raw = re.sub(r"\s*\(?Days?\)?$", "", raw, flags=re.I)
        if key == "epbg_percent":
            raw = raw.removesuffix("%").strip()
        match = AMOUNT.fullmatch(raw)
        if match:
            number = float(match[1].replace(",", ""))
            return int(number) if number.is_integer() else number
        return None
    if key == "seller_documents":
        return raw.split("*In case", 1)[0].strip()
    return raw


def ocr_page(page):
    tesseract = shutil.which("tesseract")
    if not tesseract:
        return ""
    raster = io.BytesIO()
    page.to_image(resolution=220).original.save(raster, format="PNG")
    result = subprocess.run(
        [tesseract, "stdin", "stdout", "--psm", "3"],
        input=raster.getvalue(), capture_output=True, timeout=60, check=True,
    )
    return result.stdout.decode("utf-8", errors="replace")


def link_record(page_number, label, url=None):
    if url:
        path = urlsplit(url).path.casefold()
        if "/specificationdocument/" in path:
            label = "Buyer Specification Document"
        elif "/gtc/pdfbydate/" in path:
            label = "GeM General Terms and Conditions"
    return {"page": page_number, "label": label, "url": url}


def page_links(page, text, page_number):
    links = {}
    for annotation in page.hyperlinks:
        url = annotation.get("uri", "")
        if not URL.fullmatch(url):
            continue
        x0, top, x1, bottom = annotation["x0"], annotation["top"], annotation["x1"], annotation["bottom"]
        box = (max(x0, page.bbox[0]), max(top - 2, page.bbox[1]),
               min(x1, page.bbox[2]), min(bottom + 2, page.bbox[3]))
        label = ""
        if box[0] < box[2] and box[1] < box[3]:
            label = clean(page.crop(box).extract_text())
        links.setdefault(url, link_record(page_number, label or unquote(Path(urlsplit(url).path).name) or url, url))
    for match in URL.finditer(text):
        url = match[0].rstrip(".,;:)]}")
        links.setdefault(url, link_record(page_number, unquote(Path(urlsplit(url).path).name) or url, url))

    linked_text = " ".join(
        f"{record['label']} {unquote(record['url'])}" for record in links.values()
    ).casefold()
    for line in text.splitlines():
        if URL.search(line):
            continue
        for match in FILE_REFERENCE.finditer(line):
            if match[0].casefold() not in linked_text:
                links.setdefault(match[0], link_record(page_number, match[0]))
    return list(links.values())


def delivery_table(rows, page_number):
    for index, row in enumerate(rows):
        cells = [clean(cell).rpartition("/")[2].strip().casefold() for cell in row]
        if "address" not in cells or "delivery days" not in cells or "quantity" not in cells:
            continue
        address, days, qty = (cells.index(label) for label in ("address", "delivery days", "quantity"))
        officer = next((i for i, cell in enumerate(cells) if "consignee" in cell or cell == "officer"), None)
        for values in rows[index + 1:]:
            if max(address, days, qty) >= len(values):
                continue
            site = clean(values[address])
            count = field_value("quantity", clean(values[qty]))
            lead_time = field_value("delivery_days", clean(values[days]))
            if site and (count is not None or lead_time is not None):
                contact = clean(values[officer]) if officer is not None and officer < len(values) else ""
                yield {"address": site, "officer": contact, "quantity": count, "days": lead_time, "page": page_number}
        return


def security_section(line, current):
    match = SECURITY_SECTION.search(line)
    if match:
        return match[1].casefold() + "_required"
    if re.search(r"(?:Bid Details?|Splitting|(?:MSE|MII) (?:Purchase Preference|Compliance))\s*:?$", line, re.I):
        return None
    return current


def extract_table(rows, page_number, candidates, items):
    item_column = quantity_column = None
    section = None
    for row in rows:
        cells = [clean(cell) for cell in row]
        if len(cells) < 2:
            continue
        if item_column is None and len(cells) >= 3:
            item_header = next((i for i, cell in enumerate(cells) if re.search(
                r"(?:^|/)\s*(?:Description of Items?|Item Description|BOQ Item|Item Name)\s*$", cell, re.I)), None)
            qty_header = next((i for i, cell in enumerate(cells) if re.search(
                r"(?:^|/)\s*(?:Qty\.?|Quantity)(?:\s*\([^)]+\))?\s*$", cell, re.I)), None)
            if item_header is not None and qty_header is not None:
                item_column, quantity_column = item_header, qty_header
                continue
        if item_column is not None and max(item_column, quantity_column) < len(cells):
            item = cells[item_column]
            quantity = field_value("quantity", cells[quantity_column])
            if item and quantity is not None and item.casefold() not in {"total", "grand total"}:
                items.append({"item": item, "quantity": quantity, "page": page_number})
            continue
        section = security_section(cells[0], section)
        if section and SECTION_REQUIRED.fullmatch(cells[0].rpartition("/")[2].strip()):
            required = field_value(section, cells[1])
            if required:
                candidates.setdefault(section, []).append((required, page_number))
        for key, pattern in FIELD_PATTERNS.items():
            if pattern.search(cells[0]):
                value = field_value(key, cells[1])
                if value is not None:
                    candidates.setdefault(key, []).append((value, page_number))


def inline_candidates(text, page_number, candidates):
    lines = [clean(line) for line in text.splitlines()]
    section = None
    for index, line in enumerate(lines):
        section = security_section(line, section)
        required = SECTION_REQUIRED.fullmatch(line.rpartition("/")[2].strip()) if section else None
        if required:
            raw = required[1] or (lines[index + 1] if index + 1 < len(lines) else "")
            value = field_value(section, raw)
            if value:
                candidates.setdefault(section, []).append((value, page_number))
        for key, pattern in INLINE_PATTERNS.items():
            match = pattern.fullmatch(line)
            if not match:
                continue
            raw = match[1].lstrip(" /:")
            if not raw and index + 1 < len(lines):
                raw = lines[index + 1]
                if any(other.fullmatch(raw) for other in INLINE_PATTERNS.values()):
                    continue
            value = field_value(key, raw)
            if value is not None:
                candidates.setdefault(key, []).append((value, page_number))


def oem_authorization(pages, fields, evidence, issues):
    matches = {}
    if explicit := fields.get("oem_required"):
        matches[explicit] = (evidence["oem_required"], f"OEM authorization field says {explicit}.")
    for page_number, text in enumerate(pages, 1):
        for clause in re.split(r"(?<=[.!?;])\s+|\n\s*\n|\n(?=\s*\d+\.\s)", text):
            clause = clean(clause)
            match = OEM_AUTHORIZATION.search(clause)
            if not match:
                continue
            before = clause[max(0, match.start() - 100):match.start()]
            after = clause[match.end():match.end() + 110]
            no_requirement = re.match(
                r"\s*[:–(\-]?\s*(?:(?:is|are)\s+)?"
                r"(?:not required|not mandatory|optional|(?:shall be |is )?waived|(?:required\s*:?\s*)?no\b)",
                after, re.I,
            )
            required = re.match(
                r"\s*[:–(\-]?\s*(?:(?:is|are)\s+)?(?:required|mandatory|yes\b|"
                r"(?:must|shall) be (?:submitted|uploaded|provided|furnished))",
                after, re.I,
            )
            submission = re.search(r"\b(?:must|shall|is required to)\s+(?:submit|upload|provide|furnish)\b[^.;]{0,45}$", before, re.I)
            if no_requirement or required or submission:
                status = "Conditional" if OEM_CONDITION.search(before + " " + match[0] + " " + after) else (
                    "No" if no_requirement else "Yes")
                matches[status] = (page_number, clean(before + match[0] + after))
    documents = fields.get("seller_documents", "")
    if not matches and OEM_AUTHORIZATION.search(documents):
        matches["Yes"] = (evidence["seller_documents"], documents)
    if len(matches) == 1 and "Multiple oem required values" not in issues:
        status, (page_number, wording) = next(iter(matches.items()))
        return status, f"p.{page_number} · {wording}"
    if matches or "Multiple oem required values" in issues:
        return "Check documents", "PDF contains different OEM authorization statements."
    if "requested in atc" in documents.casefold():
        return "Check documents", f"p.{evidence['seller_documents']} · ATC certificate listed without an OEM authorization description."
    return "Check documents", "No explicit OEM authorization statement found in the main PDF."


def extract_pdf(data, filename):
    tables, inline, items, pages, links = {}, {}, [], [], []
    heading_items, deliveries = [], []
    ocr_used = unreadable = False
    with pdfplumber.open(io.BytesIO(data), unicode_norm="NFKC") as document:
        if not document.pages:
            raise ValueError("PDF has no pages")
        for number, page in enumerate(document.pages, start=1):
            text = page.extract_text() or ""
            if len(clean(text)) < 30 and page.images:
                ocr_text = ocr_page(page)
                if clean(ocr_text):
                    ocr_used = True
                    text = ocr_text
                else:
                    unreadable = True
            pages.append(text)
            if number <= 5:
                inline_candidates(text, number, inline)
            lines = [clean(line) for line in text.splitlines() if clean(line)]
            for heading, next_line in zip(lines, lines[1:]):
                if re.search(r"/\s*Technical Specifications$|^Technical Specifications$", next_line, re.I):
                    match = ITEM_HEADING.fullmatch(heading)
                    if match:
                        quantity = field_value("quantity", match[2])
                        if quantity is not None:
                            heading_items.append({"item": match[1], "quantity": quantity, "unit": match[3].strip(), "page": number})
            for table in page.extract_tables():
                deliveries.extend(delivery_table(table, number))
                extract_table(table, number, tables, items)
            links.extend(page_links(page, text, number))
            page.close()

    fields, evidence, issues = {}, {}, []
    for key in FIELDS:
        found = tables.get(key) or inline.get(key) or []
        values = dict(found)
        if len(values) == 1:
            fields[key], evidence[key] = next(iter(values.items()))
        elif len(values) > 1 and key not in {"item", "quantity"}:
            issues.append("Multiple " + key.replace("_", " ") + " values")
    if payment := re.search(r"\bwithin\s+(\d+)\s+days?\b", fields.get("payment_terms", ""), re.I):
        fields["payment_days"] = int(payment[1])
        evidence["payment_days"] = evidence["payment_terms"]
    if fields.get("epbg_percent", 0) > 0 and "epbg_required" not in fields:
        fields["epbg_required"] = "Yes"
        evidence["epbg_required"] = evidence["epbg_percent"]

    if ocr_used:
        issues.append("OCR used; verify values against the PDF")
    if unreadable or not any(clean(page) for page in pages):
        issues.append("Image-only or unreadable page; check OCR and source")

    header = clean(pages[0])
    labelled = re.search(r"\b(?:Bid|RA) Number\s*:?\s*(" + BID.pattern + ")", header, re.I)
    tender = bid_id(labelled[1]) if labelled else bid_id(header)
    if not tender:
        tender = bid_id(" ".join(pages))
    corrigendum = re.search(r"\bcorrigendum\b", filename.replace("_", " "), re.I) or re.search(
        r"^\s*(?:[^A-Za-z]*/\s*)?(?:Bid\s+)?Corrigendum\b", pages[0], re.I | re.M)
    is_bid = any(key in fields for key in ("category", "buyer", "deadline", "ra_enabled")) or (
        labelled and re.search(r"\b(?:Bid|RA) Document\b", header, re.I))
    kind = "Corrigendum" if corrigendum else ("Bid document" if is_bid else "Related PDF")
    amount = fields.get("emd_amount")
    emd = fields.get("emd_required", "Unknown")
    if amount is not None and emd == "Unknown" and "Multiple emd required values" not in issues:
        emd = "Yes" if amount > 0 else "No"
    elif (emd == "No" and amount is not None and amount > 0) or (emd == "Yes" and amount == 0):
        emd = "Unknown"
        issues.append("EMD requirement conflicts with the amount")
    ra = fields.get("ra_enabled", "Standalone RA" if "/R/" in tender else "Unknown")
    category = fields.get("category", "")
    items = items or heading_items
    item = fields.get("item") or " | ".join(dict.fromkeys(row["item"] for row in items))
    generic = re.match(r"^(?:BOQ(?:\s+Bid)?|Custom Bid for (?:Goods|Services))\s*(?:$|[-–:])", category, re.I)
    if not item and category:
        item = category[generic.end():].strip() if generic else category
    customer = fields.get("buyer") or fields.get("department") or fields.get("ministry")
    oem, oem_evidence = oem_authorization(pages, fields, evidence, issues)
    if kind == "Bid document":
        missing = [label for label, value in (("customer", customer), ("category", category), ("item or scope", item),
                   ("EMD status", emd if emd != "Unknown" else ""), ("RA status", ra if ra != "Unknown" else "")) if not value]
        if missing:
            issues.append("Check " + ", ".join(missing))
        if generic and not items and category.casefold().startswith(("boq", "custom bid for goods")):
            issues.append("Check the linked BOQ for individual items")
    if not tender:
        issues.append("GeM bid number missing or ambiguous")
    return {
        **fields, "tender": tender, "kind": kind, "emd": emd, "ra": ra, "item": item,
        "customer": customer, "pages": evidence, "links": links, "items": items,
        "deliveries": deliveries, "oem": oem, "oem_evidence": oem_evidence,
        "issues": issues, "version": EXTRACTION_VERSION,
    }
