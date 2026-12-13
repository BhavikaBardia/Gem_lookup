# GeM Tender Dashboard

Browse the GeM register, filter by closing date (IST), bid status, category, state or ministry, EMD, and OEM authorization, and open a tender for more details. Star rows to add them to **Favorites**. The shortlist is shared across browsers and devices connected to the same dashboard.

## Run locally

Use Node.js 22 or newer. From the `dashboard` directory, run:

```sh
npm ci
npm run build
npm start
```

Open [the local dashboard](http://127.0.0.1:4173). Use `npm run dev` instead of the build and start commands when editing the app.

## Load an Excel workbook

The local setup uses the data imported from `GeM Tenders.xlsx`. To load a newer workbook or set up a fresh checkout, run the following from `dashboard`. Install `openpyxl` once in your Python environment.

```sh
python3 -m pip install openpyxl
python3 import-workbook.py '../GeM Tenders.xlsx'
```

The importer accepts the **Tenders** tab from the Mac watcher or the **GeM Tenders** tab from a Google Sheets Excel export. Choose **Refresh data** after replacing the snapshot. PDF links pointing to local files on the Mac are unavailable on a remote host. Links with web addresses retain their original access permissions.

## Host for your team

1. Use a Node.js host with HTTPS. Set the app directory to `dashboard`, the build command to `npm ci && npm run build`, and the start command to `npm start`.
2. Set `HOST=0.0.0.0`. Set a `DASHBOARD_PASSWORD` in your host's secrets to protect the dashboard if the host does not already provide access control. The default username is `gem`. Set `DASHBOARD_USER` to choose a different one.
3. Use a persistent disk mounted as `DATA_DIR`. Copy `data/tenders.json` to that directory if using Excel, or run the importer with `--output /path/to/data/tenders.json`. The server stores favorites in `favorites.json` in the same directory. Use one app instance with this file-based storage.

Excel snapshots and favorites are excluded from Git. Python is only needed where the Excel import is run. The deployed app runs on Node.js.

## Optional live Google Sheets connection

The default sheet ID and tab ID already point to the [GeM tender register](https://docs.google.com/spreadsheets/d/1Q1tYUHIaeKAd5ZLGbjxaYyp2vtqw2uTONwXGtDDsjTY/edit#gid=279476442).

1. Enable the Google Sheets API in a Google Cloud project and create a service account. Share the spreadsheet with the service account email as **Viewer**. [Google service account setup](https://developers.google.com/identity/protocols/oauth2/service-account)
2. Store the service-account JSON in your server's secret `GOOGLE_SERVICE_ACCOUNT_JSON` or point `GOOGLE_APPLICATION_CREDENTIALS` at a server-only key file. See `.env.example` for the full set of configuration variables.
3. Start the app and choose **Refresh data**. The source will show **Google Sheets** after a successful read. If the service is temporarily unavailable, the dashboard shows the last fetched data or the Excel snapshot when available.
