#!/usr/bin/env bash
# Run every Firefly benchmark and fail the job if any of them goes over budget.
#
# Each benchmark prints its own tables, appends the same thing to the GitHub
# job summary when there is one, and writes results/<name>.json. This script is
# the order, the host banner and the exit code.
#
# Env:
#   ONLY        benchmarks to run, space separated  (default: all six)
#   ITERATIONS  calls per timed sample              (default: 20000)
#   SAMPLES     timed samples per subject           (default: 7)
#   SCENARIO    run one behaviour scenario by name  (default: all of them)
#   BUDGETS     path to the budget file             (default: budgets.json)
set -uo pipefail

cd "$(dirname "$0")/.."

# The benchmarks are TypeScript and are run as they are, with no build step and
# no loader between the measurement and what is being measured. Node strips the
# types itself from 22.18 on.
node -e '
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
	process.stderr.write(`Node ${process.versions.node} cannot run TypeScript directly; this harness needs 22.18 or newer.\n`);
	process.exit(1);
}
' || exit 1

BENCHMARKS="${ONLY:-overhead allocation idle startup behaviour comparison}"
FAILED=()
STARTED=$(date +%s)

printf 'Firefly-Bench\n'
printf 'Host:    %s vCPU, %s\n' "$(nproc)" "$(awk -F': ' '/model name/{print $2; exit}' /proc/cpuinfo)"
printf 'Runtime: node %s\n' "$(node --version)"
printf 'Subject: firefly-limiter@%s\n' "$(node -p 'JSON.parse(require("node:fs").readFileSync("node_modules/firefly-limiter/package.json", "utf8")).version' 2>/dev/null || echo unknown)"
printf 'Running: %s\n' "$BENCHMARKS"

for name in $BENCHMARKS; do
	if [ ! -f "bench/$name.ts" ]; then
		printf '\nno benchmark called %s\n' "$name" >&2
		FAILED+=("$name")
		continue
	fi

	if ! node "bench/$name.ts"; then
		FAILED+=("$name")
	fi
done

ELAPSED=$(( $(date +%s) - STARTED ))

printf '\n----------------------------------------\n'
printf 'Finished in %s s\n' "$ELAPSED"

if [ "${#FAILED[@]}" -ne 0 ]; then
	printf 'FAIL: %s\n' "${FAILED[*]}" >&2

	if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
		printf '\n> **Over budget:** %s\n' "${FAILED[*]}" >>"$GITHUB_STEP_SUMMARY"
	fi

	exit 1
fi

printf 'PASS: every benchmark within budget\n'

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
	printf '\n> Every benchmark within budget, in %s s.\n' "$ELAPSED" >>"$GITHUB_STEP_SUMMARY"
fi
