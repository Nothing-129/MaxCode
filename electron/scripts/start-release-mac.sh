#!/bin/bash
# Run on the trusted host, targeting a fresh isolated macOS VM over SSH.
set -euo pipefail
repo=Nothing-129/MaxCode
[[ $# == 1 && $1 != -* ]] || { echo 'Usage: bash electron/scripts/start-release-mac.sh user@isolated-vm' >&2; exit 2; }
guest=$1
label=maxcode-release-mac-arm64
if [[ -n ${MAXCODE_TEST_RUNNER_LABEL:-} ]]; then
  [[ $MAXCODE_TEST_RUNNER_LABEL =~ ^maxcode-test-[0-9]+-(electron|server|packaged)$ ]] || exit 2
  label=$MAXCODE_TEST_RUNNER_LABEL
fi
remote=(ssh -T -a -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes)
if [[ -n ${MAXCODE_RELEASE_SSH_CONFIG:-} ]]; then
  remote+=(-F "$MAXCODE_RELEASE_SSH_CONFIG")
fi
remote+=("$guest")
# Verify the guest before registering anything. Never copy the host gh login.
"${remote[@]}" 'set -eu
  test "$(uname -sm)" = "Darwin arm64"
  case "$(sysctl -n hw.model)" in VirtualMac*) ;; *) echo "Expected a Virtualization.framework guest" >&2; exit 1 ;; esac
  test "$(id -un)" = "$(stat -f %Su /dev/console)"
  test "$(id -u)" != 0
  case " $(id -Gn) " in *" admin "*) echo "Expected a non-admin build account" >&2; exit 1 ;; esac
  pgrep -x Finder >/dev/null
  if pgrep -x "Setup Assistant" >/dev/null; then exit 1; fi
  xcodebuild -checkFirstLaunchStatus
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
  if test -f ~/runner-cache/$file; then
    cp ~/runner-cache/$file runner.tar.gz
  else
    curl -fsSL --max-time 300 --retry 2 https://github.com/actions/runner/releases/download/v$version/$file -o runner.tar.gz
  fi
  echo '$digest  runner.tar.gz' | shasum -a 256 -c -
  tar xzf runner.tar.gz
  ./bin/Runner.Listener --version"
if [[ ${MAXCODE_RUNNER_PROBE_ONLY:-} == 1 ]]; then
  echo 'Runner preflight passed; not registering with GitHub.'
  exit 0
fi
# JIT runners accept one job and deregister. Never print the encoded config.
gh api --method POST "repos/$repo/actions/runners/generate-jitconfig" \
  -f name="maxcode-mac-$(uuidgen)" -F runner_group_id=1 \
  -f "labels[]=$label" --jq .encoded_jit_config |
  "${remote[@]}" 'set -eu
    cd ~/maxcode-runner
    export PATH=/opt/homebrew/bin:$HOME/.cargo/bin:$PATH
    IFS= read -r config
    test -n "$config"
    exec caffeinate -i ./run.sh --jitconfig "$config"'
