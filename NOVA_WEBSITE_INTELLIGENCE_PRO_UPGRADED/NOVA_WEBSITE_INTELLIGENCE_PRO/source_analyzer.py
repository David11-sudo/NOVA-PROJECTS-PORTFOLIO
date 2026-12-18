"""Safe analyzer for source archives supplied by an authorized site owner."""
from __future__ import annotations
import os, re, zipfile, json
from pathlib import Path
from datetime import datetime, timezone

ALLOWED = {'.py','.js','.jsx','.ts','.tsx','.php','.rb','.go','.java','.cs','.cpp','.h','.hpp','.sql','.prisma','.graphql','.gql','.json','.yaml','.yml','.toml','.ini','.xml','.html','.css','.sh','.ps1'}
SECRET_NAMES = {'.env','.env.local','.env.production','id_rsa','id_ed25519','credentials.json','secrets.json'}
SKIP_PARTS = {'node_modules','.git','.venv','venv','__pycache__','vendor','dist','build','coverage','uploads','logs'}
MAX_ARCHIVE = 40 * 1024 * 1024
MAX_FILES = 1500
MAX_MEMBER = 2 * 1024 * 1024


def _safe_member(name: str) -> bool:
    p = Path(name)
    low = name.lower()
    if p.is_absolute() or '..' in p.parts or any(x.lower() in SKIP_PARTS for x in p.parts):
        return False
    if p.name.lower() in SECRET_NAMES or p.suffix.lower() not in ALLOWED:
        return False
    if any(x in low for x in ('private_key','wallet_backup','keystore','secret','credential')):
        return False
    if p.suffix.lower() == '.sql' and any(x in low for x in ('dump','backup','data_export')):
        return False
    return True


def analyze_source_zip(file_storage, destination: str) -> dict:
    os.makedirs(destination, exist_ok=True)
    stream = file_storage.stream
    stream.seek(0, os.SEEK_END)
    size = stream.tell()
    stream.seek(0)
    if size > MAX_ARCHIVE:
        raise ValueError('Source archive is too large (maximum 40 MB).')
    saved, skipped, categories = [], [], {'backend': [], 'database_schema': [], 'configuration': [], 'frontend': []}
    total = 0
    try:
        with zipfile.ZipFile(stream) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                if len(saved) >= MAX_FILES:
                    skipped.append({'file': info.filename, 'reason': 'file-count limit'})
                    continue
                if info.file_size > MAX_MEMBER:
                    skipped.append({'file': info.filename, 'reason': 'file-size limit'})
                    continue
                if not _safe_member(info.filename):
                    skipped.append({'file': info.filename, 'reason': 'excluded path, extension or possible secret'})
                    continue
                if total + info.file_size > MAX_ARCHIVE:
                    skipped.append({'file': info.filename, 'reason': 'total extraction limit'})
                    continue
                rel = Path(*Path(info.filename).parts)
                out = Path(destination) / rel
                out.parent.mkdir(parents=True, exist_ok=True)
                data = zf.read(info)
                out.write_bytes(data)
                total += len(data)
                item = {'file': str(rel).replace('\\','/'), 'bytes': len(data)}
                saved.append(item)
                low = info.filename.lower()
                if rel.suffix.lower() == '.sql' or 'migration' in low or 'schema' in low or rel.suffix.lower() in {'.prisma','.graphql','.gql'}:
                    categories['database_schema'].append(item['file'])
                elif rel.suffix.lower() in {'.json','.yaml','.yml','.toml','.ini','.xml'} and any(k in low for k in ('config','setting','package','composer','requirements','pom','docker')):
                    categories['configuration'].append(item['file'])
                elif rel.suffix.lower() in {'.html','.css','.jsx','.tsx'}:
                    categories['frontend'].append(item['file'])
                else:
                    categories['backend'].append(item['file'])
    except zipfile.BadZipFile as exc:
        raise ValueError('The uploaded file is not a valid ZIP archive.') from exc
    report = {
        'created_at': datetime.now(timezone.utc).isoformat(),
        'source': 'User-supplied authorized source archive',
        'files_saved': len(saved), 'bytes_saved': total,
        'categories': categories, 'saved_files': saved, 'excluded_files': skipped,
        'limitations': ['This analyzes only the source files you supplied and are authorized to access.',
                        'A website URL alone cannot reveal private server-side source code or a private database.',
                        'Database contents and user records are not extracted. Only supplied schema/migration/model files are retained.',
                        'Secret files, environment files, private keys, dependency folders and likely database dumps are excluded.']
    }
    with open(Path(destination) / 'NOVA_SOURCE_ANALYSIS.json', 'w', encoding='utf-8') as f:
        json.dump(report, f, indent=2)
    with open(Path(destination) / 'NOVA_SOURCE_ANALYSIS.txt', 'w', encoding='utf-8') as f:
        f.write('NOVA AUTHORIZED SOURCE ANALYSIS\n\n')
        f.write(f"Files saved: {len(saved)}\nBytes saved: {total}\n\n")
        for group, files in categories.items():
            f.write(group.upper() + '\n')
            f.write('\n'.join('- ' + x for x in files) + '\n\n')
        f.write('LIMITATIONS\n' + '\n'.join('- ' + x for x in report['limitations']))
    return report
