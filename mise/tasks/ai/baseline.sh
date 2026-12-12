#!/usr/bin/env bash
#MISE description="Run the whole AI eval (pages in both accounts, from the photo and from its recognized text, own text, list, refine, and the held-out refine set, which is only reported, never gated) with --runs 5 against the model's baseline, service/internal/ai/testdata/eval/baseline.<model>.json, report regressions (none without that file) and list the cases failing every run as known failing; --update writes the result as the model's new baseline, --cache (and --recache, --cache-dir DIR) goes to every set and asks only the requests whose answer the cache lacks, RUNS=N changes the runs; it asks one case at a time (--jobs 1), since cases asked together flip"
set -uo pipefail
cd service
mode=()
for arg in "$@"; do
	if [ "$arg" = "--update" ]; then mode+=(--update-baseline); else mode+=("$arg"); fi
done
out=$(mktemp -d "${TMPDIR:-/tmp}/rezepte-ai-baseline.XXXX")
go build -o "$out/aieval" ./cmd/aieval || exit 1
fail=0
for set in "pages-de:--source pages --locale de" "pages-en:--source pages --locale en" "pages-de-text:--source pages --locale de --mode text" "pages-en-text:--source pages --locale en --mode text" "own:--source own" "list:--source list" "refine:--source refine" "refine-heldout:--source refine --heldout"; do
	name=${set%%:*}
	# shellcheck disable=SC2086 # the set's flags split on purpose
	if ! "$out/aieval" ${set#*:} --runs "${RUNS:-5}" --jobs 1 --baseline internal/ai/testdata/eval "${mode[@]+"${mode[@]}"}" >"$out/$name.log" 2>&1; then
		fail=1
	fi
	sed -n '/^===== /,$p' "$out/$name.log"
done
echo "ai:baseline: every answer and check is in $out"
exit $fail
