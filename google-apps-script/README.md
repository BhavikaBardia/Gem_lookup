# GeM tender checker for Google Drive

Use this version if your team drops tender PDFs into Google Drive and works in Google Sheets. The script scans the chosen folders and their subfolders on a 15-minute schedule, even when your Mac is off. It creates one tender row per GeM bid number. Use the Mac watcher if you need a live Excel file or need to capture hyperlinks embedded behind buttons in the source PDF.

## Set it up

1. Open the Google Sheet that should hold the tender register. Choose **Extensions → Apps Script**.
2. Paste the contents of [Code.gs](./Code.gs) into the editor.
3. Replace `PASTE_GOOGLE_DRIVE_FOLDER_ID` in `folderIds` with the ID from the Drive folder link, just after `/folders/`. Enter more IDs in the array if needed. Start with a folder in **My Drive** that you have access to.
4. In the Apps Script sidebar, click **Services → +**, add **Drive API** using version **v3**, and save. If your Apps Script project uses a standard Google Cloud project, enable the Drive API there too. [Google’s Advanced Drive service](https://developers.google.com/apps-script/advanced/drive)
5. Select **importGeMPdfs** in the function menu and click **Run**. Approve the Google permissions and check that the sample bid appears in **GeM Tenders**. **GeM Documents** shows source PDFs and any conversion errors. You can rerun `importGeMPdfs` manually after correcting a failed import.
6. Run **startGeMWatcher** once from the same account. That account owns the recurring trigger. Use the Apps Script **Triggers** panel to stop it. The first run processes up to eight PDFs, and the next runs pick up the rest. [Google’s guide to installable triggers](https://developers.google.com/apps-script/guides/triggers/installable)

## If the function dropdown is empty

1. Go to **Editor**, select **Code.gs**, and replace the previous tender script with the full contents of [the updated Code.gs](./Code.gs). Keep your existing folder IDs. Keep one copy of the tender script in the Apps Script project.
2. Save the project. Fix any syntax error the editor shows before continuing. In **Project Settings**, enable the **Chrome V8 runtime** if that option is available. [Google’s guide to syntax errors](https://developers.google.com/apps-script/guides/support/troubleshooting) · [V8 runtime settings](https://developers.google.com/apps-script/guides/v8-runtime)
3. With **Code.gs** selected, use the function dropdown next to **Run** to select **importGeMPdfs**. If the project saved successfully and the dropdown is still empty, reload the editor tab and select **Code.gs** again.

## Read history

**GeM Documents** records the PDF name, Drive file ID, original link, and read status. An unchanged Drive file is skipped. When Drive provides a matching content checksum, a rename or identical re-upload reuses the saved extraction without downloading the PDF or running OCR. Different content can be processed even when the filename is the same. **Retry** means the read failed and is still eligible for another attempt. [Google Drive file metadata](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)

If you already use this script, replace **Code.gs**, keep your folder IDs, and retain **GeM Documents**. The next run adds the read-status and checksum columns to the existing tab and fills them from the saved results and Drive metadata.

## How to verify a tender

- **Column order.** **GeM Tenders** starts with **Bid number**, **Category**, **Department Name**, **Address**, **Closing (IST)**, **EMD required**, and **ePBG required**. **Address** lists one consignee or delivery address per line. **Organisation Name**, **State Name**, the EMD amount, and the ePBG percentage follow in the register.
- **ePBG.** An unclear requirement shows **Unknown**. A conflict between the printed requirement and percentage is flagged in **Review**.
- **Upgrading the register.** The next import moves the existing columns into this order. Older PDFs use their saved extraction, so newly added fields may be blank for those rows.
- **Bid start date.** An explicit start date in the main PDF goes into **GeM Tenders**. If the PDF gives only its document date, add the bid number, the actual start date, and its reference link to **GeM Start Dates**. Use `YYYY-MM-DD` or `YYYY-MM-DD HH:mm` in India Standard Time. The script uses this entry on the next refresh and marks its source.
- **OEM authorization.** The result is **Yes**, **No**, **Conditional**, or **Check documents**. A generic ATC certificate stays **Check documents**. Add the buyer specification, ATC, or corrigendum to the Drive folder so its wording is checked too. If it lacks a bid number in its text, include the bid number in the filename, for example `GEM-2026-B-8283675-ATC.pdf`. The register shows the cited wording and flags contradictory answers.
- **Links.** **Main PDF** opens the original in Drive. **Links found** captures URLs visible in the extracted text. Use the source PDF for hyperlinks embedded behind labels like **Download**. Google Drive converts the PDF to a temporary Google Doc for text extraction and the script moves that temporary Doc to Trash after reading it. [Google Drive file conversion](https://developers.google.com/workspace/drive/api/guides/manage-uploads)
- **Excel.** For a snapshot, use **File → Download → Microsoft Excel (.xlsx)**. The cloud register updates in Google Sheets. [Google Drive export formats](https://developers.google.com/workspace/drive/api/guides/ref-export-formats)

For the supplied sample, a PDF-only import should leave the bid start date blank and show **Check documents** for OEM authorization. Add a sourced start date in **GeM Start Dates** and add any missing eligibility PDFs to complete the check.
