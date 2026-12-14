#!/usr/bin/env bash
#MISE description="Build, start the binary on a free port with a temp data dir, run Playwright"
#MISE depends=["//:build"]
#USAGE arg "[args]..." var=#true help="Passed to Playwright: spec files, --grep, --shard or other Playwright flags"
#
# The frontend end-to-end suite runs against the production binary, which
# serves the built SPA from one origin. This starts an *empty* instance - no
# --demo - because every spec creates the recipes and users it needs.
# See docs/memory/content/howtos/verify-ui.mdx.
set -euo pipefail
. mise/lib/instance.sh

# Its own port, not the backend's: the suite runs beside `mise run dev`.
PORT="${REZEPTE_E2E_PORT:-${RZP_E2E_PORT:?run this through mise: mise run e2e}}"
RZP_PORT_HINT="stop that process, or run with REZEPTE_E2E_PORT=<other>"

# UTC for the binary and Playwright alike, as on CI: the service counts
# meal-plan weeks in its local zone, and the specs compute dates in Node.
export TZ=UTC

rzp_require_binary e2e
rzp_require_free_port e2e "$PORT"
rzp_make_data_dir
# Mail specs need Mailpit (mise run mail:up); without it frontend/e2e/mail.test.ts
# skips, and fails on CI, whose e2e job starts it.
PW_MAIL_ENV=()
if rzp_mailpit_up; then
	PW_MAIL_ENV=(MAILPIT_URL="http://${RZP_MAILPIT_HOST:-localhost}:$RZP_MAILPIT_UI_PORT"
		MAILPIT_SMTP_HOST="${RZP_MAILPIT_HOST:-localhost}" MAILPIT_SMTP_PORT="$RZP_MAILPIT_SMTP_PORT")
fi
# "${PW_MAIL_ENV[@]+"${PW_MAIL_ENV[@]}"}" below, not a bare
# "${PW_MAIL_ENV[@]}": on bash < 4.4 (macOS ships 3.2 as /bin/bash) an empty
# array expands to an unbound variable under `set -u`. The `+` form expands
# to nothing at all when the array is empty instead of touching it.
#
# REZEPTE_PUBLIC_URL is always set: mail and sign-in through a provider both
# need it, and neither is configured through the environment - mail.test.ts
# saves Mailpit in the settings, and with Dex up this script saves Dex there
# below, so the Sign-in card stays editable. -u drops REZEPTE_OIDC_* a
# developer exported (the line `mise run oidc:up` prints): they would lock the
# card, and the save below would quietly leave the locked provider in force.
# -u clears REZEPTE_ADMIN_USER so a developer who exports it still gets the
# `admin` that frontend/e2e/helpers.ts logs in as. The password follows the
# repository's rule for bootstrapped users, username + 1234
# (docs/memory/content/conventions/dev-credentials.mdx).
#
# REZEPTE_LOCALE=en: the suite's selectors are English
# (frontend/e2e/helpers.ts pins the PARAGLIDE_LOCALE cookie to English before
# every login). That pin only reaches the unauthenticated /login page - a
# login response sets the cookie from the account's own stored locale, and
# every account this suite creates without naming one (admin included) takes
# this default. English is the default anyway; it is spelled out so that a
# developer's own REZEPTE_LOCALE (a German `mise run demo`, say) cannot leak
# into the suite and flip the language after the first login.
env -u REZEPTE_ADMIN_USER \
	-u REZEPTE_OIDC_ISSUER -u REZEPTE_OIDC_CLIENT_ID -u REZEPTE_OIDC_CLIENT_SECRET -u REZEPTE_OIDC_NAME -u REZEPTE_OIDC_CREATE_ACCOUNTS -u REZEPTE_OIDC_ALLOW_UNVERIFIED_EMAIL \
	REZEPTE_ADDR=":$PORT" REZEPTE_DATA_DIR="$RZP_DATA_DIR" REZEPTE_ADMIN_PASSWORD=admin1234 \
	REZEPTE_LOCALE=en REZEPTE_PUBLIC_URL="http://localhost:$PORT" REZEPTE_UPDATE_CHECK=false \
	service/bin/rezepte &
PID=$!
trap 'rzp_stop "$PID"; rm -f "${jar:-}"' EXIT
rzp_wait_healthz e2e "$PORT" "$PID" 5

# OIDC specs need the test provider; with Dex up (mise run oidc:up) the owner
# saves it as the instance's provider, without it frontend/e2e/oidc.test.ts
# skips (and fails on CI, whose e2e job starts Dex). A failure here fails the
# run rather than skipping them unnoticed.
if rzp_dex_up; then
	jar="$(mktemp)"
	if ! rzp_login "$PORT" "$jar" admin admin1234 || ! rzp_oidc_configure "$PORT" "$jar"; then
		echo "e2e: Dex answers, but saving it as the sign-in provider failed" >&2
		exit 1
	fi
fi

# Each run writes its failures (trace, screenshot) to a folder of its own:
# Playwright empties its output folder at the start, so the next run would
# take the trace of a failure that does not come back. mktemp, not the time
# alone: e2e-ci containers share test-results and can start in one second.
cd frontend && mkdir -p test-results && out="$(mktemp -d "test-results/$(date +%Y%m%d-%H%M%S)-XXXX")" &&
	env "${PW_MAIL_ENV[@]+"${PW_MAIL_ENV[@]}"}" E2E_BASE_URL="http://localhost:$PORT" \
		bun run test:e2e --output "$out" "$@"
