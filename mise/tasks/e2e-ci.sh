#!/usr/bin/env bash
#MISE description="Run e2e specs under CI load: the Playwright image, 1 CPU, 2 workers, no retries"
#USAGE arg "[args]..." var=#true help="Passed to Playwright; separate several runs with --next, each naming a spec file"
#
# The tree is copied into the CI image, not mounted: the host's node_modules
# and binary belong to another platform. Each --next set rebuilds and starts
# a fresh instance (mise run e2e), all in one container with one tool install.
# CI stays unset, so the mail and OIDC specs skip here: they need Mailpit and
# Dex, which run on the host (see the e2e how-to) and on GitHub.
#
# One CPU, not two: a Mac's core outruns a hosted runner's. The WebKit card
# test that timed out on GitHub passed 10 of 10 here at --cpus=2 and timed
# out 10 of 10 at --cpus=1.
set -euo pipefail

# Every set names a spec file: the full suite runs on GitHub only.
set_ok=
for a in "$@" --next; do
	if [ "$a" = --next ]; then
		[ -n "$set_ok" ] || { echo "e2e-ci: every run names a spec file (*.test.ts); the full suite runs on GitHub only" >&2; exit 2; }
		set_ok=
	else case "$a" in *.test.ts | *.test.ts:*) set_ok=1 ;; esac; fi
done

image="$(yq '.jobs.e2e.container.image' .github/workflows/check.yml)"
# The container's mise is the host's, the one that writes mise.lock: the
# cache volume kept whatever version it first got, and an older one cannot
# read a newer lockfile and installs unlocked tools.
mise_version="$(mise version --json | yq -p json '.version' | cut -d' ' -f1)"
# One slot per two Docker CPUs, so concurrent containers never share a core,
# and per SLOT_MEMORY of the Docker VM's memory: too many containers at once
# crashed Chromium for lack of it. On a Mac only the performance cores count:
# seven slots on ten of them and four efficiency cores timed tests out.
SLOT_MEMORY=$((2 * 1024 * 1024 * 1024))
cpus=$(docker info --format '{{.NCPU}}')
fast=$(sysctl -n hw.perflevel0.physicalcpu 2>/dev/null || echo "$cpus")
[ "$fast" -ge "$cpus" ] || cpus=$fast
slots=$((cpus / 2))
by_memory=$(($(docker info --format '{{.MemTotal}}') / SLOT_MEMORY))
[ "$by_memory" -ge "$slots" ] || slots=$by_memory
[ "$slots" -ge 1 ] || slots=1
# A slot is a flock on fd 9, which the kernel drops when the last process
# holding it ends, however it ends: no pid file, no stale lock to reap. fd 9
# stays open in the container's docker client, so the slot lasts as long as it.
lock=
for _ in $(seq 720); do
	for s in $(seq 1 "$slots"); do
		exec 9>"/tmp/rezepte-e2e-ci-$s.lock"
		if perl -MFcntl=:flock -e 'open(my $f, ">&=", 9) or die "$!"; flock($f, LOCK_EX | LOCK_NB) or exit 1'; then
			lock=$s
			break 2
		fi
	done
	sleep 5 # a host-side queue for a free slot, not a test wait
done
[ -n "$lock" ] || { echo "e2e-ci: no free slot for an hour" >&2; exit 1; }
trap 'docker rm -f "rezepte-e2e-ci-$lock" >/dev/null 2>&1 || true' EXIT
docker rm -f "rezepte-e2e-ci-$lock" >/dev/null 2>&1 || true
mkdir -p frontend/test-results

# Tracked and untracked-unignored files, minus tracked files deleted in the
# working tree; COPYFILE_DISABLE keeps macOS tar from adding ._ files.
git ls-files -co --exclude-standard -z |
	while IFS= read -r -d '' f; do if [ -e "$f" ] || [ -L "$f" ]; then printf '%s\0' "$f"; fi; done |
	COPYFILE_DISABLE=1 tar --null -T - -cf - |
	docker run --rm -i --cpus=1 --ipc=host --name "rezepte-e2e-ci-$lock" \
		-v "rezepte-e2e-ci-cache-$lock:/root" \
		-v "$PWD/frontend/test-results:/work/frontend/test-results" \
		"$image" bash -c '
			set -euo pipefail
			mkdir -p /work && cd /work && tar -xf -
			export PATH="$HOME/.local/bin:$PATH" MISE_YES=1
			[ "$(mise version 2>/dev/null | cut -d" " -f1)" = "$1" ] ||
				curl -fsS https://mise.run | MISE_VERSION="v$1" sh
			shift
			mise trust -a && mise install && mise run //frontend:install:deps
			echo "e2e-ci: the mail and oidc specs skip here; run them with mise run mail:up / oidc:up and mise run e2e"
			run=() rc=0
			for a in "$@" --next; do
				if [ "$a" = --next ]; then
					mise run e2e "${run[@]}" --workers 2 --retries 0 || rc=1
					run=()
				else run+=("$a"); fi
			done
			exit $rc
		' -- "$mise_version" "$@"
