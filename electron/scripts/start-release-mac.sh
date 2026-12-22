#!/bin/bash
# Run on the trusted host, targeting a fresh isolated macOS VM over SSH.
set -euo pipefail
repo=Nothing-129/MaxCode
[[ $# == 1 && $1 != -* ]] || { echo 'Usage: bash electron/scripts/start-release-mac.sh user@isolated-vm' >&2; exit 2; }
guest=$1
remote=(ssh -T -a -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes "$guest")
# Verify the guest before registering anything. Never copy the host gh login.
"${remote[@]}" 'set -eu
  test "$(uname -sm)" = "Darwin arm64"
  case "$(sysctl -n hw.model)" in VirtualMac*) ;; *) echo "Expected a Virtualization.framework guest" >&2; exit 1 ;; esac
  test "$(id -un)" = "$(stat -f %Su /dev/console)"
  test "$(id -u)" != 0
  xcodebuild -version
  export PATH=/opt/homebrew/bin:$HOME/.cargo/bin:$PATH
  rustup --version
  mkdir -m 700 "$HOME/maxcode-runner"
'
asset=$(gh api "repos/$repo/actions/runners/downloads" --jq '.[] | select(.os=="osx" and .architecture=="arm64") | [.filename,.sha256_checksum] | @tsv')
IFS=$'\t' read -r file digest <<< "$asset"
[[ $file =~ ^actions-runner-osx-arm64-([0-9]+\.[0-9]+\.[0-9]+)\.tar\.gz$ ]] || exit 1
version=${BASH_REMATCH[1]}
[[ $digest =~ ^[a-fA-F0-9]{64}$ ]] || exit 1
"${remote[@]}" "set -eu; cd ~/maxcode-runner
  curl -fsSL https://github.com/actions/runner/releases/download/v$version/$file -o runner.tar.gz
  echo '$digest  runner.tar.gz' | shasum -a 256 -c -
  tar xzf runner.tar.gz"
# JIT runners accept one job and deregister. Never print the encoded config.
gh api --method POST "repos/$repo/actions/runners/generate-jitconfig" \
  -f name="maxcode-mac-$(uuidgen)" -F runner_group_id=1 \
  -f 'labels[]=maxcode-release-mac-arm64' --jq .encoded_jit_config |
  "${remote[@]}" 'set -eu
    cd ~/maxcode-runner
    export PATH=/opt/homebrew/bin:$HOME/.cargo/bin:$PATH
    IFS= read -r config
    test -n "$config"
    exec caffeinate -i ./run.sh --jitconfig "$config"'
