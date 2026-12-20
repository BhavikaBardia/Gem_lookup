# GeM Tender Dashboard

Browse the GeM register, filter by closing date (IST), bid status, category, state or ministry, EMD, and OEM authorization, and open a tender for more details. Star rows to add them to **Favorites**. The shortlist is shared across browsers and devices connected to the same dashboard.

The **All tenders** tab shows current, scheduled, and undated bids. Once a bid reaches its closing deadline in IST, it appears under **Closed tenders**. A closed bid can still be reviewed in **Favorites** if it was starred.

Tender cards show a recognized city or district from the delivery address, or the state when only the PIN code gives a reliable match. The bundled lookup uses district and head-office names and PIN codes associated with a single state or union territory. It is derived from the Department of Posts' [All India Pincode Directory](https://www.data.gov.in/resource/all-india-pincode-directory-till-last-month) under the Government Open Data Licence – India using this [CSV snapshot](https://github.com/dropdevrahul/pincodes-india/blob/main/pincode.csv). Address matching runs locally in the browser.

Tender details show buyer specification documents and GeM category specification links. The dashboard reads URLs from the **Specification document** field, labelled links in the Excel **Documents** tab, or recognised GeM links in **Links found**. If the register lacks a link, `specification-links.json` in `DATA_DIR` can supply it as an array of URLs keyed by bid number.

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

1. Use a Node.js 22+ host with HTTPS. Set the app directory to `dashboard`, the build command to `npm ci && npm run build`, and the start command to `npm start`. The Node process serves both the built frontend and `/api/tenders`.
2. Set `HOST=0.0.0.0`. Set a `DASHBOARD_PASSWORD` in your host's secrets to protect the dashboard if the host does not already provide access control. The default username is `gem`. Set `DASHBOARD_USER` to choose a different one.
3. For Excel, put `tenders.xlsx` or `tenders.json` in `DATA_DIR`. When the dashboard uses file-based favorites, it stores them in `favorites.json` in the same directory. Use a persistent disk and one app instance with this storage.

The repository includes `data/favorites.json`, which contains the saved tender IDs. When setting up a new instance with a custom `DATA_DIR`, copy that file there to carry over the shortlist. The Favorites tab shows saved IDs that match records in the loaded tender source. Workbook files, snapshots, and `specification-links.json` are local data files. Upload them to the host's persistent disk as needed, or connect Google Sheets for live data.

On Render, a redeploy, restart, or free-instance spin-down can discard changes to favorites stored on the default filesystem. On a paid service, point `DATA_DIR` inside the attached disk's mount path to keep favorite changes across those events. [Render persistent disks](https://render.com/docs/disks) · [Render free service limits](https://render.com/docs/free)

## Live Google Sheets with Apps Script

Use this connection to let Render call an Apps Script web app attached to your GeM spreadsheet. The dashboard reads tenders, saves favorites, and marks tenders deleted by bid number.

1. In the [GeM tender spreadsheet](https://docs.google.com/spreadsheets/d/1Q1tYUHIaeKAd5ZLGbjxaYyp2vtqw2uTONwXGtDDsjTY/edit#gid=279476442), open **Extensions → Apps Script**. Create a script file named `GeMApi` and paste [GeMApi.gs](apps-script/GeMApi.gs) into it. Keep the existing PDF watcher in the same Apps Script project.
2. Under **Project Settings → Script properties**, set `GEM_SPREADSHEET_ID` to `1Q1tYUHIaeKAd5ZLGbjxaYyp2vtqw2uTONwXGtDDsjTY` and set `GEM_APPS_SCRIPT_TOKEN` to a random secret. Generate one with `openssl rand -hex 32`. [Apps Script properties](https://developers.google.com/apps-script/guides/properties)
3. In Apps Script, choose **Deploy → New deployment → Web app**. Use **Execute as Me** and **Who has access: Anyone** so Render can reach the endpoint. The script checks the shared secret before accessing the spreadsheet. Authorize the deployment and copy the URL ending in `/exec`. [Apps Script web apps](https://developers.google.com/apps-script/guides/web)
4. In Render’s runtime environment, set `GEM_APPS_SCRIPT_URL` to the deployed URL and `GEM_APPS_SCRIPT_TOKEN` to the same secret. For the dashboard Delete button, set `GOOGLE_SHEETS_WRITE=1`. Enable the dashboard password or protect the deployed service with your team's access control before giving users access to Delete. Choose **Save and deploy**. [Render runtime settings](https://render.com/docs/configure-environment-variables)
5. Open the dashboard and click **Refresh data**. The source should show **Google Sheets**. If the register contains expired bids, look under **Closed tenders**.

### Favorites in Google Sheets

With Apps Script configured, the dashboard saves the shared shortlist in the **GeM Favorites** tab. Each saved or removed bid has a **Favorite** value of **Yes** or **No**. The **Favorite in dashboard** column in **GeM Tenders** looks up that value by bid number, so it follows the bid when the PDF watcher rebuilds the register. Edit the value in **GeM Favorites** to change it from the spreadsheet.

For an existing setup, save the updated **GeMApi.gs** and edit the current web app deployment to use a **New version**. This retains the same `/exec` URL. The first dashboard connection imports the saved IDs from that server's `favorites.json`. Later connections read the Google Sheet. [Manage Apps Script deployments](https://developers.google.com/apps-script/concepts/deployments)

### Bid assignments in Google Sheets

Use the assignee dropdown on a tender card or under **Key details** to assign a bid to **Mukesh** or **Arham**, or choose **Unassigned** to clear it. Open **Assignments** in the sidebar to see counts and filter bids by assignee. Turn on **Show closed bids** to include past bids. The first assignment creates the **GeM Assignments** tab. Each assignment is saved by bid number and follows that bid across dashboard views and PDF imports. Use the latest Apps Script deployment to enable assignments. The same URL and token are used for favorites and assignments.

### Apps Script requests

Send JSON in a `POST` to the web app. Include `token` and `action` in the body. A successful response has `ok: true`. Failures have `ok: false` and a `code`.

| Action | Other fields | Effect |
| --- | --- | --- |
| `read` | Optional `id` | Returns register rows and the IDs marked deleted. |
| `create` | `id`, `values` | Adds a bid with the specified fields. |
| `update` | `id`, `values` | Updates the specified fields on an existing bid. |
| `delete` | `id` | Marks the bid in **GeM Deleted Tenders** and keeps its register row. |
| `favorites` | Optional `id` with boolean `saved` | Reads the shared shortlist or sets a bid to Yes or No. The first call returns `needsSeed` until the dashboard supplies the legacy `seed` list. |
| `assign` | `id`, `assignee` | Assigns a bid to one of the names returned by `read`. Send an empty string to clear the assignment. |

Use the exact register headings as `values` keys, such as `Item / scope`, `Quantity`, and `Specification document`. For dates, send `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm:ss` in IST. Use `null` to clear a field.

The API stores create and update changes by bid number in **GeM Dashboard Changes**. To preserve those changes during PDF imports, use the updated [PDF watcher source](../google-apps-script/Code.gs). If you manage a customized watcher, add this before `gemWriteRegister_` writes `rows` to the sheet:

```js
if (typeof gemApiApplyChanges_ === "function") gemApiApplyChanges_(book, headers, rows, formats);
```

## Live Google Sheets with a service account

The default sheet ID and tab ID already point to the [GeM tender register](https://docs.google.com/spreadsheets/d/1Q1tYUHIaeKAd5ZLGbjxaYyp2vtqw2uTONwXGtDDsjTY/edit#gid=279476442).

1. Enable the Google Sheets API in a Google Cloud project and create a service account. Share the spreadsheet with the service account email as **Viewer**. [Google service account setup](https://developers.google.com/identity/protocols/oauth2/service-account)
2. Store the complete service-account JSON in your host's **runtime environment** as `GOOGLE_SERVICE_ACCOUNT_JSON`, or point `GOOGLE_APPLICATION_CREDENTIALS` at a key file mounted on that server. Set `GOOGLE_SHEET_ID` and `GOOGLE_SHEET_GID` if using another register. See `.env.example` for the full set of configuration variables.
3. Start the app and choose **Refresh data**. The source will show **Google Sheets** after a successful read. If the service is temporarily unavailable, the dashboard shows the last fetched data or the Excel snapshot when available.

### Diagnose an empty deployment

- Open `/api/tenders` on the deployed dashboard's address. It should return JSON with `source`, `tenders`, and any setup warning. An HTML or missing API response means the host needs to run `npm start` as a Node service.
- An empty source means the deployed instance needs a workbook on its own disk or credentials and access to the private Google Sheet. Browser sign-in is separate from the Node server's service account.
- If the API returns rows and **All tenders** is empty, check **Closed tenders** for expired bids.
- If the spreadsheet's **GeM Tenders** tab is itself empty, run `importGeMPdfs` and set up `startGeMWatcher` using the Google Apps Script guide. The dashboard reads the register that process fills. [GeM Google Apps Script setup](../google-apps-script/README.md)

### Enable Delete with a service account

Give the service account **Editor** access to the tender spreadsheet, set `GOOGLE_SHEETS_WRITE=1` in the server's environment, and restart the server. Confirm **Delete tender** from a row's trash button to mark the bid as deleted and hide it from the dashboard.

The dashboard stores the bid number and timestamp in **GeM Deleted Tenders** and displays **Yes** under **Deleted in dashboard** on the original tender row. The flag follows the bid number when the watcher rewrites the register. The Google Sheets connection must confirm the write before the dashboard hides the row. Excel mode can read existing deletion marks and can use cached marks during a connection outage.
