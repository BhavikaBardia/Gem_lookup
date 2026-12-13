# GeM Tender Register

Add a GeM bid PDF to a watched folder. The tool reads it locally and updates a sortable Excel workbook.

For Google Drive and a cloud-based Google Sheets register, see the [Google Apps Script version](google-apps-script/README.md).

For a browser dashboard with tender filters and shared favorites, see the [GeM Tender Dashboard setup](dashboard/README.md).

## Start the watcher on this Mac

1. Open **Start GeM Watcher.command** in Finder. This creates **Tender Inbox** and **GeM Tenders.xlsx** on the first run.
2. Put bid PDFs in **Tender Inbox** or its subfolders. For an online drive, point the watcher at a folder already synced and available locally by Google Drive for desktop, OneDrive, or Dropbox. To choose a different folder, run this from the project directory:

   ```bash
   bash "Start GeM Watcher.command" --folder "/path/to/your/tender folder"
   ```

   Repeat `--folder` for multiple folders. Add `--output "/path/to/GeM Tenders.xlsx"` if you want the workbook elsewhere. Use a new output name for the first run at a new location.
3. Leave the Terminal window running. The watcher checks every 15 seconds and reads a new file once its size and modification time agree across two scans. It imports existing PDFs too. Reopen the workbook after a refresh to see the latest rows. The watcher works while the Mac is awake and the folder is available. Open the launcher again after a restart.
4. Use the filters on **Tenders** to sort by category, buying organisation, item, EMD, reverse auction, or closing date. Open the source PDF and check **Review** before relying on flagged values.

Run a one-time import by executing `gem_tender_tool.py` with the bundled Codex Python and omitting `--watch`. The supplied launcher looks for that Python and the workbook writer uses the bundled Node runtime. Python dependencies for a separate setup are in `requirements.txt`. Set `GEM_NODE` and `GEM_NODE_MODULES` if you have the workbook runtime installed in a different location. Tesseract on your PATH enables text recognition for image-only pages. Those values are flagged for review.

## What goes into Excel

| Tab | Contents |
| --- | --- |
| Tenders | One row per GeM bid or RA number, with category, buyer, items or scope, quantity, EMD, RA, OEM authorization, start and closing dates, and the source PDF. A start date supplied from a separate listing links to that listing. |
| Items | Line descriptions, quantities, and any units from supported item tables or technical specification headings. Check the BOQ where item details are in an annexure. |
| Delivery | Consignee address, reporting officer, quantity, and delivery days from supported delivery tables. |
| Bid Details | Bid opening and offer validity, evaluation, ePBG, inspection, payment terms, seller documents, preferences, and auto-extension settings where stated. |
| Documents | The original PDF, related PDFs and corrigenda, clickable links found in the PDF, and filenames referenced without a URL. Bid number and source page help locate the attachment. |
| Review | Missing or conflicting fields, PDF read errors, OCR, and version or corrigendum checks. |

Exact PDF copies share one record. If several different main PDFs have the same bid number, the register shows the newest document date it can read and flags the tender for review. A corrigendum copied into the folder is listed with its bid number when the number appears in its text. Read it before using the main bid deadline or other conditions. EMD is the stated requirement for the tender. Check the tender's exemption terms for your eligibility.

OEM authorization shows **Yes**, **No**, or **Conditional** when the main bid PDF gives an explicit requirement or exemption. **Check documents** means the bid PDF leaves it unclear. Review the linked specifications, ATC, and corrigenda for the exact condition.

The tool regenerates its workbook to refresh the register. Keep manual edits in a separate copy. The hidden `.GeM Tenders.gem-state` directory next to the workbook remembers the imports. Links to local PDFs use the paths on this Mac. Links captured from the PDFs keep their original address and may require the access specified by the publisher.

## Getting today's public bids from GeM

Open [GeM All Bids](https://bidplus.gem.gov.in/all-bids), use the ongoing bids listing, and sort by the newest **Bid Start Date** if offered. Use the **Start Date** shown on each result to select today's entries in India Standard Time. Download the matching bid PDFs into the watched folder. The workbook keeps **Document dated** and **Bid starts (IST)** as independent fields.

For unattended collection, first identify a GeM-supported or authorised data feed that exposes bid and publication timestamps. This version starts processing when the PDFs arrive in the watched folder.
