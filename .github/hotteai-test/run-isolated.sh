#!/usr/bin/env bash
set -euo pipefail

mode="$1"
candidate="$2"
trusted_tests="$3"
name="hotteai-test-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-1}-${mode}"
marker="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  printf '\n::%s::\n' "$marker"
}
trap cleanup EXIT

# Output from the candidate must not be interpreted as GitHub workflow commands.
printf '::stop-commands::%s\n' "$marker"
timeout --kill-after=10s 180s docker run --rm --name "$name" \
  --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 2g --cpus 2 --pids-limit 256 --ipc none --log-driver none \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=384m,mode=1777 \
  --mount "type=bind,src=${candidate},dst=/candidate,readonly" \
  --mount "type=bind,src=${trusted_tests},dst=/trusted,readonly" \
  -e HTTP_PROXY= -e HTTPS_PROXY= -e NO_PROXY= -e ALL_PROXY= \
  -e http_proxy= -e https_proxy= -e no_proxy= -e all_proxy= \
  hotteai-isolated-tests /bin/bash -euc '
    mkdir /tmp/project
    cp -R /candidate/. /tmp/project/
    cd /tmp/project
    case "$1" in
      build) exec python3 -IB /opt/hotteai/build-candidate.py /tmp/project /opt/hotteai/trusted ;;
      node|browser)
        rm -rf /tmp/project/tests
        cp -R /trusted /tmp/project/tests
        if [[ "$1" == node ]]; then exec node /opt/hotteai/verify-node.mjs; fi
        exec python3 -IB tests/browser.py ;;
      *) exit 2 ;;
    esac
  ' -- "$mode" 2>&1 | head -c 262144
