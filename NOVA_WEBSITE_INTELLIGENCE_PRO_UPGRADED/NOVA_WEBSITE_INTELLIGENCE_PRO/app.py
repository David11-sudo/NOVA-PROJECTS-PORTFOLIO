from flask import Flask, render_template, request, jsonify, send_file
from extractor import extract_website
from source_analyzer import analyze_source_zip
import os, tempfile, shutil

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 45 * 1024 * 1024

@app.get("/")
def index():
    return render_template("index.html")

@app.post("/api/extract")
def extract():
    data = request.get_json(silent=True) or {}
    url = (data.get("url") or "").strip()
    try:
        pages = int(data.get("pages", 15))
        pages = max(1, min(pages, 50))
        result = extract_website(url, pages)
        return jsonify(result)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception as exc:
        app.logger.exception("Extraction failed")
        return jsonify({"error": f"Extraction failed: {exc}"}), 500

@app.post("/api/source-upload")
def source_upload():
    data = request.form
    folder = (data.get("folder") or "").strip()
    upload = request.files.get("source_zip")
    if not folder or not os.path.isdir(folder):
        return jsonify({"error": "Run website extraction first, then upload the authorized source ZIP."}), 400
    if not upload or not upload.filename.lower().endswith(".zip"):
        return jsonify({"error": "Choose a ZIP archive containing source code you own or are authorized to inspect."}), 400
    destination = os.path.join(folder, "authorized_source")
    try:
        report = analyze_source_zip(upload, destination)
        return jsonify(report)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

@app.post("/api/download")
def download():
    data = request.get_json(silent=True) or {}
    folder = data.get("folder")
    if not folder or not os.path.isdir(folder):
        return jsonify({"error": "Extraction folder not found. Run extraction again."}), 400
    archive = folder.rstrip("\\\\/") + ".zip"
    shutil.make_archive(folder, "zip", folder)
    return send_file(archive, as_attachment=True, download_name=os.path.basename(archive),
                     mimetype="application/zip")

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False)
