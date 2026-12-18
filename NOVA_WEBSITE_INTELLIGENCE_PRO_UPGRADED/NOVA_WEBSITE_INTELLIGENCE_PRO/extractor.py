import os, re, json, socket, ipaddress, hashlib, mimetypes
from urllib.parse import urlparse, urljoin, urldefrag, unquote
from datetime import datetime, timezone
import requests
from bs4 import BeautifulSoup

USER_AGENT = "NOVA-Website-Intelligence/2.0 (public website snapshot)"
MAX_FILE_BYTES = 8 * 1024 * 1024
MAX_TOTAL_BYTES = 80 * 1024 * 1024
MAX_ASSETS = 250
TIMEOUT = 15

def normalize_and_validate(raw):
    if not raw:
        raise ValueError("Enter a website URL.")
    if "://" not in raw:
        raw = "https://" + raw
    p = urlparse(raw)
    if p.scheme not in ("http", "https") or not p.hostname:
        raise ValueError("Enter a valid website address beginning with http:// or https://.")
    host = p.hostname.lower()
    if host == "localhost" or host.endswith((".localhost", ".local")):
        raise ValueError("Local and private network targets are not allowed.")
    try:
        for info in socket.getaddrinfo(host, None):
            address = ipaddress.ip_address(info[4][0])
            if not address.is_global:
                raise ValueError("This website resolves to a private, local or reserved IP address.")
    except socket.gaierror:
        raise ValueError("The website domain could not be resolved.")
    return raw.rstrip("/"), p.netloc.lower()

def safe_path(url, root, fallback_ext=".bin"):
    parsed = urlparse(url)
    path = unquote(parsed.path or "/")
    if path.endswith("/"):
        path += "index.html"
    path = path.lstrip("/")
    path = re.sub(r"[^A-Za-z0-9._/-]", "_", path)
    parts = [p for p in path.split("/") if p not in ("", ".", "..")]
    if not parts:
        parts = ["index" + fallback_ext]
    if len(parts) > 8:
        parts = parts[-8:]
    name = os.path.join(root, *parts)
    if parsed.query:
        stem, ext = os.path.splitext(name)
        name = stem + "_" + hashlib.sha1(parsed.query.encode()).hexdigest()[:8] + ext
    return name

def get_response(session, url):
    # Validate every hostname before making a request, including linked assets.
    p = urlparse(url)
    if p.scheme not in ("http", "https") or not p.hostname:
        return None
    host = p.hostname.lower()
    if host == "localhost" or host.endswith((".localhost", ".local")):
        return None
    try:
        for info in socket.getaddrinfo(host, None):
            if not ipaddress.ip_address(info[4][0]).is_global:
                return None
        response = session.get(url, timeout=TIMEOUT, allow_redirects=True, stream=True)
        final_host = urlparse(response.url).hostname or ""
        for info in socket.getaddrinfo(final_host, None):
            if not ipaddress.ip_address(info[4][0]).is_global:
                response.close()
                return None
        return response
    except (requests.RequestException, socket.gaierror, ValueError):
        return None

def save_response(response, destination, remaining):
    os.makedirs(os.path.dirname(destination), exist_ok=True)
    total = 0
    with open(destination, "wb") as out:
        for chunk in response.iter_content(65536):
            if not chunk:
                continue
            total += len(chunk)
            if total > min(MAX_FILE_BYTES, remaining):
                out.close()
                try: os.remove(destination)
                except OSError: pass
                return 0
            out.write(chunk)
    return total

def detect_tech(html, headers, asset_urls):
    text = (html + " " + " ".join(asset_urls)).lower()
    found = set()
    signatures = {
        "WordPress": ["wp-content", "wp-includes"],
        "Shopify": ["cdn.shopify.com", "shopify-section"],
        "Wix": ["wixstatic.com"],
        "Webflow": ["data-wf-page", "webflow.js"],
        "React": ["react", "__react"],
        "Next.js": ["_next/static", "__next_data__"],
        "Vue.js": ["vue"],
        "Angular": ["ng-version"],
        "Bootstrap": ["bootstrap"],
        "Tailwind CSS": ["tailwind"]
    }
    for name, terms in signatures.items():
        if any(term in text for term in terms):
            found.add(name)
    for key in ("Server", "X-Powered-By"):
        if headers.get(key):
            found.add(key + ": " + headers[key][:100])
    if "cloudflare" in headers.get("Server", "").lower() or headers.get("CF-Ray"):
        found.add("Cloudflare")
    return sorted(found)

def extract_website(raw_url, page_limit=15):
    target, main_host = normalize_and_validate(raw_url)
    session = requests.Session()
    session.headers.update({"User-Agent": USER_AGENT, "Accept": "*/*"})
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    domain = re.sub(r"[^A-Za-z0-9.-]", "_", urlparse(target).netloc)
    output = os.path.abspath(os.path.join("extractions", f"{domain}_{stamp}"))
    os.makedirs(output, exist_ok=True)
    site_dir = os.path.join(output, "website_files")
    os.makedirs(site_dir, exist_ok=True)

    queue = [(target, 0)]
    visited = set()
    page_rows = []
    asset_rows = []
    tech = set()
    first_headers = {}
    total_bytes = 0
    asset_seen = set()
    internal_links = set()

    while queue and len(page_rows) < page_limit:
        page_url, level = queue.pop(0)
        page_url = urldefrag(page_url)[0]
        if page_url in visited:
            continue
        visited.add(page_url)
        response = get_response(session, page_url)
        if response is None:
            page_rows.append({"url": page_url, "status": "Could not fetch", "title": "", "saved_as": ""})
            continue
        status = response.status_code
        content_type = response.headers.get("Content-Type", "")
        if not first_headers:
            first_headers = dict(response.headers)
        if "text/html" not in content_type.lower():
            response.close()
            page_rows.append({"url": page_url, "status": status, "title": "(not HTML)", "saved_as": ""})
            continue
        raw = response.raw.read(2 * 1024 * 1024, decode_content=True)
        final_url = response.url
        response.close()
        html = raw.decode("utf-8", errors="replace")
        soup = BeautifulSoup(html, "html.parser")
        title = soup.title.get_text(" ", strip=True) if soup.title else ""
        description_tag = soup.find("meta", attrs={"name": re.compile("^description$", re.I)})
        description = description_tag.get("content", "") if description_tag else ""
        page_path = safe_path(final_url, site_dir, ".html")
        if not os.path.splitext(page_path)[1]:
            page_path += ".html"
        os.makedirs(os.path.dirname(page_path), exist_ok=True)
        with open(page_path, "w", encoding="utf-8", errors="replace") as f:
            f.write(html)
        rel_page = os.path.relpath(page_path, output)

        asset_candidates = []
        for tag, attr in (("img", "src"), ("script", "src"), ("source", "src"),
                          ("video", "poster"), ("audio", "src")):
            for node in soup.find_all(tag):
                value = node.get(attr) or node.get("data-src")
                if value:
                    asset_candidates.append((urljoin(final_url, value), tag))
        for node in soup.find_all("link", href=True):
            rel = " ".join(node.get("rel", [])).lower()
            if any(x in rel for x in ("stylesheet", "icon", "preload", "manifest")):
                asset_candidates.append((urljoin(final_url, node["href"]), "link"))

        page_assets = []
        for asset_url, kind in asset_candidates:
            if asset_url in asset_seen or len(asset_seen) >= MAX_ASSETS:
                continue
            if urlparse(asset_url).scheme not in ("http", "https"):
                continue
            asset_seen.add(asset_url)
            ar = get_response(session, asset_url)
            if ar is None:
                asset_rows.append({"url": asset_url, "type": kind, "status": "Not downloaded"})
                continue
            ctype = ar.headers.get("Content-Type", "")
            dest = safe_path(ar.url, site_dir)
            if os.path.commonpath([site_dir, os.path.abspath(dest)]) != site_dir:
                ar.close()
                continue
            size = save_response(ar, dest, MAX_TOTAL_BYTES - total_bytes)
            ar.close()
            if size:
                total_bytes += size
                rel = os.path.relpath(dest, output)
                row = {"url": asset_url, "type": kind, "content_type": ctype,
                       "bytes": size, "saved_as": rel}
                asset_rows.append(row)
                page_assets.append(asset_url)
            else:
                asset_rows.append({"url": asset_url, "type": kind, "status": "Skipped (size limit)"})
            if total_bytes >= MAX_TOTAL_BYTES:
                break

        tech.update(detect_tech(html, dict(response.headers) if response else {}, page_assets))
        links = []
        for a in soup.find_all("a", href=True):
            u = urldefrag(urljoin(final_url, a["href"]))[0]
            if urlparse(u).scheme in ("http", "https"):
                links.append(u)
                if urlparse(u).netloc.lower() == main_host and u not in visited and len(queue) < page_limit * 4:
                    queue.append((u, level + 1))
                    internal_links.add(u)

        page_rows.append({
            "url": page_url, "final_url": final_url, "status": status, "title": title,
            "description": description, "saved_as": rel_page,
            "headings": [{"tag": h.name, "text": h.get_text(" ", strip=True)[:200]}
                         for h in soup.find_all(re.compile("^h[1-6]$"))[:40]],
            "links_found": len(links), "assets_found": len(asset_candidates)
        })
        if total_bytes >= MAX_TOTAL_BYTES:
            break

    # Fetch public site discovery files.
    extras = {}
    for filename in ("robots.txt", "sitemap.xml"):
        r = get_response(session, target + "/" + filename)
        if r:
            dest = os.path.join(site_dir, filename)
            size = save_response(r, dest, MAX_TOTAL_BYTES - total_bytes)
            extras[filename] = {"status": r.status_code, "saved_as": os.path.relpath(dest, output) if size else ""}
            total_bytes += size
            r.close()
        else:
            extras[filename] = {"status": "Not available", "saved_as": ""}

    security_headers = {k: first_headers.get(k, "Not observed") for k in [
        "Strict-Transport-Security", "Content-Security-Policy", "X-Content-Type-Options",
        "X-Frame-Options", "Referrer-Policy", "Permissions-Policy"
    ]}
    report = {
        "tool": "NOVA Website Intelligence Pro",
        "target": target,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "pages_scanned": len(page_rows),
        "assets_downloaded": sum(1 for a in asset_rows if a.get("saved_as")),
        "bytes_downloaded": total_bytes,
        "technologies_detected": sorted(tech),
        "security_headers": security_headers,
        "discovery_files": extras,
        "pages": page_rows,
        "assets": asset_rows,
        "limitations": [
            "This is a public frontend snapshot, not a copy of the private web server.",
            "Backend source code, databases, private APIs, credentials and server configuration are not accessible through normal public browsing.",
            "Some JavaScript applications assemble content after page load; this requests-based edition may not capture all rendered content.",
            "Only linked assets explicitly referenced by the inspected HTML are downloaded. CSS-referenced background images and dynamically loaded assets may be missed.",
            "Page count, individual file size, total download size and asset count are capped to keep the scan manageable."
        ]
    }
    with open(os.path.join(output, "NOVA_REPORT.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False)
    with open(os.path.join(output, "NOVA_REPORT.txt"), "w", encoding="utf-8") as f:
        f.write("NOVA WEBSITE INTELLIGENCE PRO\\n")
        f.write("Target: " + target + "\\n")
        f.write("Pages: " + str(len(page_rows)) + "\\nAssets downloaded: " + str(report["assets_downloaded"]) + "\\n")
        f.write("Technologies: " + ", ".join(sorted(tech)) + "\\n\\n")
        f.write("PAGES\\n")
        for p in page_rows:
            f.write(f'- {p.get("status")} | {p.get("title")} | {p.get("url")} | {p.get("saved_as")}\\n')
        f.write("\\nASSETS\\n")
        for a in asset_rows:
            f.write(f'- {a.get("type")} | {a.get("url")} | {a.get("saved_as", a.get("status",""))}\\n')
        f.write("\\nLIMITATIONS\\n- " + "\\n- ".join(report["limitations"]))
    report["output_folder"] = output
    return report
