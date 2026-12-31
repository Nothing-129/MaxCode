"""Make the exact, NUL-delimited rsync allowlist and content manifest for 226."""
import hashlib
import json
import os
import re
from pathlib import Path
import sys


EXCLUDED_DIRS = {
    '.git', '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config',
    '.pi', '.claude', '.codex', '.idea', '.vscode', '.venv', '__pycache__',
    'node_modules', 'target', '.next', 'dist', 'out', 'coverage', '.cache',
    'secrets', 'credentials', '.turbo', '.pnpm-store', '.vercel', '.local',
    '.maxcode', '.codeg', '.secrets', '.credentials', 'keychains',
}
EXCLUDED_NAMES = {
    '.netrc', '.pypirc', '.yarnrc', '.yarnrc.yml', '.gitconfig', '.git-credentials',
    'credentials', 'credentials.json', 'credentials.toml', 'auth.json', 'secrets.json',
    'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'local.properties', '.ds_store',
}
EXCLUDED_SUFFIXES = ('.pem', '.key', '.p12', '.pfx', '.keystore', '.jks', '.log',
                     '.mobileprovision', '.tsbuildinfo', '.sqlite', '.sqlite3', '.env',
                     '.sqlite-wal', '.sqlite-shm', '.db-wal', '.db-shm', '.keychain-db')


def snapshot(root, tmp):
    hashes = {}
    staging = tmp / 'snapshot'
    staging.mkdir()
    skipped = 0
    with (tmp / 'files').open('wb') as files:
        for raw in sorted(set((tmp / 'paths').read_bytes().split(b'\0')) - {b''}):
            rel = Path(os.fsdecode(raw))
            if rel.is_absolute() or '..' in rel.parts:
                raise SystemExit('Unsafe snapshot path')
            name = rel.name.lower()
            path = root / rel
            if (EXCLUDED_DIRS.intersection(p.lower() for p in rel.parts)
                    or name in EXCLUDED_NAMES or name.startswith(('.env', '.npmrc', '.secret', '.auth'))
                    or '.env.' in name or name.startswith('config.local.')
                    or name.endswith(EXCLUDED_SUFFIXES)
                    or (name.endswith('.db') and 'fixtures' not in rel.parts)):
                # Only the repository's exact non-secret pnpm hoisting rule.
                if str(rel) != '.npmrc':
                    skipped += 1
                    continue
            if not path.exists():  # deleted but not yet staged
                continue
            if path.resolve() != path or not path.is_file():
                raise SystemExit(f'226: 不同步符号链接或特殊文件: {rel}')
            data = path.read_bytes()
            if name == '.npmrc' and data.strip() != b'public-hoist-pattern[]=@chevrotain/*':
                raise SystemExit('226: .npmrc 含非预期配置，已中止同步')
            if re.search(rb'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----\s+[a-zA-Z0-9+/=]{40}', data):
                raise SystemExit(f'226: 疑似私钥，已中止同步: {rel}')
            # Transfer only the scanned bytes, even if an editor saves midway.
            dest = staging / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            dest.chmod(0o700 if path.stat().st_mode & 0o111 else 0o600)
            hashes[str(rel)] = hashlib.sha256(data).hexdigest()
            files.write(raw + b'\0')
    if not {'package.json', 'src-tauri/Cargo.toml'} <= hashes.keys():
        raise SystemExit('226: workspace is incomplete')
    (tmp / 'manifest.json').write_text(json.dumps(hashes, sort_keys=True), encoding='utf-8')
    print(f'226: {len(hashes)} 个文件，排除 {skipped} 个文件', file=sys.stderr)


if __name__ == '__main__':
    snapshot(Path(sys.argv[1]).resolve(), Path(sys.argv[2]))
