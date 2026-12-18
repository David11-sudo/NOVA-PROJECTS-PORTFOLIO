# NOVA Website Intelligence Pro

A local Windows/VS Code tool for creating a structured snapshot of a public website and, separately, analyzing source archives that you own or are authorized to inspect.

## What one website URL can do

Enter a public URL and NOVA can save the HTML pages it can access, linked public images/scripts/stylesheets/icons/media, public `robots.txt` and `sitemap.xml` (when available), technology hints, SEO metadata, selected response headers, and JSON/text reports.

## Backend and database: important technical limit

A normal website URL does **not** expose the private server-side source code, private API implementation, database schema, database credentials, or database contents. Those resources live on the server and are not sent to an ordinary browser. NOVA will not guess credentials, bypass authentication, exploit the site, or scrape private data.

For a website you own or are authorized to inspect, use the **ADD SOURCE ZIP** option after the URL extraction. Create a ZIP from the authorized source repository/export or hosting backup. NOVA will organize supported source files under `authorized_source/`, classify backend, frontend, configuration and database schema/migration files, and create `NOVA_SOURCE_ANALYSIS.json` and `.txt` reports. It deliberately excludes `.env` files, credentials, private keys, dependency folders and likely database dumps. It does not copy live database records.

## Install on Windows

1. Extract this project ZIP.
2. Open the extracted `NOVA_WEBSITE_INTELLIGENCE_PRO` folder in VS Code.
3. Open **Terminal → New Terminal** and run:

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
python app.py
```

If PowerShell blocks activation:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\.venv\Scripts\Activate.ps1
```

4. Open `http://127.0.0.1:5000` in your browser.
5. Enter the site URL and click **EXTRACT WEBSITE**.
6. If you own or are authorized to inspect the site's source, optionally upload its source ZIP using **ADD SOURCE ZIP**.
7. Click **DOWNLOAD EVERYTHING (.ZIP)**. The extraction folder is also saved locally under `extractions/`.

## Project layout

- `app.py` — Flask routes and downloads.
- `extractor.py` — public website fetch and snapshot logic.
- `source_analyzer.py` — safe analysis of user-supplied authorized source ZIPs.
- `templates/` — web interface.
- `static/` — browser JavaScript and CSS.
- `extractions/` — generated snapshots.

## Limits

This is not a one-link full server clone. Publicly delivered frontend files can be copied when the server makes them accessible. Private backend code and database structures require an authorized source export or hosting/repository access. Dynamic browser-rendered content, CSS background assets and some JavaScript-loaded resources may not be captured by the current requests-based crawler. Respect copyright, site terms and authorization boundaries.
