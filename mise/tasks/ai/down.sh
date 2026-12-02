#!/usr/bin/env bash
#MISE description="Stop the Ollama that ai:up started (never one started any other way)"
set -euo pipefail
# shellcheck source=mise/lib/instance.sh
. mise/lib/instance.sh
if [ -f "$RZP_OLLAMA_PID" ]; then
	pid="$(cat "$RZP_OLLAMA_PID")"
	# ollama may be a child of the mise process the PID names.
	pkill -P "$pid" 2>/dev/null || true
	kill "$pid" 2>/dev/null || true
	rm -f "$RZP_OLLAMA_PID"
	echo "ai:down: stopped the Ollama ai:up started"
else
	echo "ai:down: ai:up started none; nothing to stop"
fi
