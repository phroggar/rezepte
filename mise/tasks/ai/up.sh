#!/usr/bin/env bash
#MISE description="Start a local Ollama (native, for the GPU) on :11434 and pull the default model"
set -euo pipefail
# shellcheck source=mise/lib/instance.sh
. mise/lib/instance.sh
MODEL=gemma4:e4b
if rzp_ollama_answers; then
	echo "ai:up: Ollama already answers on $RZP_OLLAMA_URL, using it"
else
	nohup mise exec "ollama@$RZP_OLLAMA_VERSION" -- ollama serve >"$RZP_OLLAMA_LOG" 2>&1 &
	echo $! >"$RZP_OLLAMA_PID"
	disown
	# The first start downloads Ollama itself.
	if ! rzp_wait_for rzp_ollama_answers; then
		echo "ai:up: Ollama did not answer on $RZP_OLLAMA_URL within about 10s; see $RZP_OLLAMA_LOG" >&2
		exit 1
	fi
	echo "ai:up: started Ollama $RZP_OLLAMA_VERSION (log $RZP_OLLAMA_LOG)"
fi
if ! rzp_ollama show "$MODEL" >/dev/null 2>&1; then
	echo "ai:up: pulling $MODEL, several GB on the first run"
	rzp_ollama pull "$MODEL"
fi
echo "ai:up: $MODEL on $RZP_OLLAMA_URL/v1"
