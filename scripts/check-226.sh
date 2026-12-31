#!/usr/bin/env bash
# Local worktree -> private, verified 226 snapshot. No Git remote is involved.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
ssh_cmd=(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10)
remote() { "${ssh_cmd[@]}" 226-server "$@"; }
usage() {
  echo '用法：bash scripts/check-226.sh --doctor | [--head] (--sync-only | pnpm ... | cargo ...)' >&2
  exit 2
}
mode=worktree
if [[ ${1:-} == --head ]]; then mode=head; shift; fi
case ${1:-} in
  --doctor|--sync-only) [[ $# == 1 ]] || usage ;;
  pnpm|cargo) [[ $# -gt 1 ]] || usage ;;
  *) usage ;;
esac
command -v rsync python3 >/dev/null
base=.cache/maxcode-check
job=''
local_tmp=$(mktemp -d "${TMPDIR:-/tmp}/maxcode-sync.XXXXXXXX")
cleanup() {
  rm -rf -- "$local_tmp"
  if [[ $job =~ ^job\.[A-Za-z0-9]+$ ]]; then
    remote "rm -rf -- $base/jobs/$job" </dev/null || true
  fi
}
trap cleanup EXIT

if [[ $1 != --doctor ]]; then
  source_root=$PWD
  if [[ $mode == head ]]; then
    revision=$(git rev-parse --verify HEAD)
    echo "仅验证本地 HEAD $revision，不包含工作区修改。" >&2
    source_root=$local_tmp/head
    mkdir "$source_root"
    git archive --format=tar "$revision" | tar -xf - -C "$source_root"
    git ls-tree -rz --name-only "$revision" >"$local_tmp/paths"
  else
    git ls-files -z --cached --others --exclude-standard >"$local_tmp/paths"
  fi
  python3 scripts/snapshot-226.py "$source_root" "$local_tmp"
  job=$(remote 'set -eu; umask 077; cd "$HOME/.cache/maxcode-check"; mkdir -p jobs source; d=$(mktemp -d jobs/job.XXXXXXXXXX); mkdir "$d/work"; basename "$d"')
  [[ $job =~ ^job\.[A-Za-z0-9]+$ ]] || exit 1
  echo "226: 同步 $mode → $job" >&2
  # A fresh destination makes deletions exact. Only the immutable source cache
  # is used for delta transfer, never a previous build's modified working tree.
  rsync -pc0 --files-from="$local_tmp/files" --copy-dest=../../../source \
    --rsync-path="flock -s $base/source.lock rsync" -e "${ssh_cmd[*]}" \
    "$local_tmp/snapshot/" "226-server:$base/jobs/$job/work/"
  remote "umask 077; cat > $base/jobs/$job/manifest.json" <"$local_tmp/manifest.json"
  rm -rf -- "$local_tmp/snapshot" "$local_tmp/head"
fi

# Quote every argument separately; ssh otherwise joins arguments with spaces.
printf -v args ' %q' "${job:-doctor}" "$@"
# From here on the remote shell owns cleanup, including on command failure.
job=''
remote "bash -s --$args" <<'REMOTE'
set -euo pipefail
umask 077
job=$1
shift
base=$HOME/.cache/maxcode-check
cd "$base"
export RUSTUP_HOME=$base/rustup CARGO_HOME=$base/cargo CARGO_BUILD_JOBS=8
export CARGO_TARGET_DIR=$base/repo/src-tauri/target INSTA_UPDATE=no
export PATH=$base/node/bin:$CARGO_HOME/bin:$PATH NEXT_TELEMETRY_DISABLED=1
export CPATH=$base/deps/usr/include/x86_64-linux-gnu
export PKG_CONFIG_SYSROOT_DIR=$base/deps
export PKG_CONFIG_PATH=$base/deps/usr/lib/x86_64-linux-gnu/pkgconfig
if [[ $1 == --doctor ]]; then
  echo "226: $(uname -sm)"
  [[ -w . && -d deps && -d $RUSTUP_HOME ]]
  command -v flock rsync python3
  node --version
  pnpm --version
  cargo --version
  rustc --version
  echo '226: 工具链可用，未同步或编译。'
  exit 0
fi
[[ $job =~ ^job\.[A-Za-z0-9]+$ ]]
dir=$base/jobs/$job
trap 'rm -rf -- "$dir"' EXIT
cd "$dir/work"
python3 - <<'PY'
import hashlib, json, pathlib, sys
manifest = pathlib.Path('../manifest.json').read_bytes()
expected = json.loads(manifest)
for path in pathlib.Path('.').rglob('*'):
    if path.is_symlink():
        sys.exit('226: unexpected symlink')
    if path.is_dir():
        continue
    if not path.is_file() or expected.pop(str(path), None) != hashlib.sha256(path.read_bytes()).hexdigest():
        sys.exit(f'226: 文件校验失败，请重新同步: {path}')
if expected:
    sys.exit('226: 缺少文件: ' + next(iter(expected)))
print('226: 已校验快照 ' + hashlib.sha256(manifest).hexdigest()[:16])
PY
# Keep the sync lock separate from the build queue. Never link mutable builds
# to cached files, and never execute code inside the shared source directory.
flock "$base/source.lock" rsync -ac --delete ./ "$base/source/" </dev/null
if [[ $1 == --sync-only ]]; then exit 0; fi
exec 9>>"$base/queue.lock"
echo "226: 等待构建锁 ($job)" >&2
flock 9
echo "226: 开始验证 ($job)" >&2
case $1 in
  pnpm) pnpm install --frozen-lockfile --prefer-offline </dev/null ;;
  cargo) cd src-tauri ;;
  *) exit 2 ;;
esac
if "$@" </dev/null; then
  echo "226: 验证通过 ($job)" >&2
else
  status=$?
  echo "226: 验证失败 ($job, exit=$status)" >&2
  exit "$status"
fi
REMOTE
