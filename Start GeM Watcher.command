#!/bin/bash
set -eu
cd -- "$(dirname -- "$0")"

runtime_python="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3"
if [[ -x "$runtime_python" ]]; then
    exec "$runtime_python" gem_tender_tool.py --watch "$@"
fi
exec python3 gem_tender_tool.py --watch "$@"
