# GeM Tender Dashboard

Browse the GeM register, filter by closing date (IST), bid status, category, state or ministry, EMD, and OEM authorization, and open a tender for more details. Star rows to add them to **Favorites**. The shortlist is shared across browsers and devices connected to the same dashboard.

The **All tenders** tab shows current, scheduled, and undated bids. Once a bid reaches its closing deadline in IST, it appears under **Closed tenders**. A closed bid can still be reviewed in **Favorites** if it was starred.

## Run locally

Use Node.js 22 or newer. From the `dashboard` directory, run:

```sh
npm ci
npm run build
npm start
```

Open [the local dashboard](http://127.0.0.1:4173). Use `npm run dev` instead of the build and start commands when editing the app.

## Load an Excel workbook

Save your workbook as `dashboard/data/tenders.xlsx`, or set `GEM_WORKBOOK_PATH` in `dashboard/.env` to the path of your workbook and restart the server once. Both `npm run dev` and `npm start` read that file directly. After saving a new version, choose **Refresh data** in the dashboard or reload the page.

When neither path is set up, the dashboard uses the Mac watcher's `GeM Tenders.xlsx` at the project root if the workbook is newer than the last imported snapshot. The source label distinguishes a workbook from a snapshot.

To create a portable JSON snapshot, install `openpyxl` in your Python environment and run the importer from `dashboard`.

```sh
python3 -m pip install openpyxl
python3 import-workbook.py '../GeM Tenders.xlsx'
```

Both Excel modes accept the **Tenders** tab from the Mac watcher or the **GeM Tenders** tab from a Google Sheets Excel export. PDF links pointing to local files on the Mac are unavailable on a remote host. Links with web addresses retain their original access permissions.

## Host for your team

1. Use a Node.js host with HTTPS. Set the app directory to `dashboard`, the build command to `npm ci && npm run build`, and the start command to `npm start`.
2. Set `HOST=0.0.0.0`. Set a `DASHBOARD_PASSWORD` in your host's secrets to protect the dashboard if the host does not already provide access control. The default username is `gem`. Set `DASHBOARD_USER` to choose a different one.
3. Use a persistent disk mounted as `DATA_DIR`. For Excel, place `tenders.xlsx` or `tenders.json` on that disk. The server stores favorites in `favorites.json` in the same directory. Use one app instance with this file-based storage.

The repository includes `data/favorites.json`, which contains the saved tender IDs. When setting up a new instance with a custom `DATA_DIR`, copy that file there to carry over the shortlist. The Favorites tab shows saved IDs that match records in the loaded tender source. Keep workbooks and tender snapshots on the host's disk or connect Google Sheets.

## Optional live Google Sheets connection

The default sheet ID and tab ID already point to the [GeM tender register](https://docs.google.com/spreadsheets/d/1Q1tYUHIaeKAd5ZLGbjxaYyp2vtqw2uTONwXGtDDsjTY/edit#gid=279476442).

1. Enable the Google Sheets API in a Google Cloud project and create a service account. Share the spreadsheet with the service account email as **Viewer**. [Google service account setup](https://developers.google.com/identity/protocols/oauth2/service-account)
2. Store the service-account JSON in your server's secret `GOOGLE_SERVICE_ACCOUNT_JSON` or point `GOOGLE_APPLICATION_CREDENTIALS` at a server-only key file. See `.env.example` for the full set of configuration variables.
3. Start the app and choose **Refresh data**. The source will show **Google Sheets** after a successful read. If the service is temporarily unavailable, the dashboard shows the last fetched data or the Excel snapshot when available.

### Enable Delete

Give the service account **Editor** access to the tender spreadsheet, set `GOOGLE_SHEETS_WRITE=1` in the server's environment, and restart the server. Confirm **Delete tender** from a row's trash button to mark the bid as deleted and hide it from the dashboard.

The dashboard stores the bid number and timestamp in **GeM Deleted Tenders** and displays **Yes** under **Deleted in dashboard** on the original tender row. The flag follows the bid number when the watcher rewrites the register. The Google Sheets connection must confirm the write before the dashboard hides the row. Excel mode can read existing deletion marks and can use cached marks during a connection outage.
