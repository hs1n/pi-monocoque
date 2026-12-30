#!/usr/bin/env bash
#
# fork-pi-install.sh — install THIS fork's Pi packages into Pi.
#
# Why this exists instead of `pi install git:<repo>`:
#   This is an npm-workspaces monorepo. Pi's git source clones the repo and
#   treats the CLONE ROOT as the package root, and it has no subdirectory
#   support (verified against pi-coding-agent 0.85.1: hosted-git-info drops
#   `/tree/<ref>/<subdir>`, and collectPackageResources only reads
#   <root>/package.json#pi plus <root>/{extensions,skills,prompts,themes}).
#   The root package.json has a `pi` manifest for that route, and it is the
#   recommended install (see INSTALL-FORK.md).
#
#   This script makes a separate Pi entry for each package instead, by LOCAL
#   PATH. Your edits apply on the next `/reload`. It installs extensions only:
#   the skills under `skills/` come only with a root install.
#
# Usage:
#   scripts/fork-pi-install.sh              # global (~/.pi/agent/settings.json)
#   scripts/fork-pi-install.sh -l           # project-local (./.pi/settings.json)
#   scripts/fork-pi-install.sh --dry-run
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Empty-array-safe expansion for bash 3.2 (macOS default).
expand() { if [ "$#" -gt 0 ]; then printf '%s\n' "$@"; fi; }

SCOPE=()          # empty => global
DRY_RUN=0

while [ "$#" -gt 0 ]; do
	case "$1" in
		-l | --local) SCOPE=(-l) ;;
		--dry-run) DRY_RUN=1 ;;
		-h | --help) sed -n '2,21p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
		*) echo "error: unknown argument: $1" >&2; exit 2 ;;
	esac
	shift
done

# The same packages as `pi.extensions` in the root package.json. Change both together.
CORE="mono-subagent mono-edit-guard mono-bash-guard mono-statusline mono-timestamps mono-desk mono-goal mono-memory mono-autoname mono-loop rpiv-ask-user-question rpiv-todo rpiv-advisor rpiv-web-tools"

echo "repo:  $REPO_ROOT"
if [ "${#SCOPE[@]}" -gt 0 ]; then echo "scope: project-local (./.pi/settings.json)"; else echo "scope: global (~/.pi/agent/settings.json)"; fi

# Local-path packages are not copied, so their dependencies must already be
# linked in the checkout. Pi installs deps only for npm/git sources.
if [ ! -d "$REPO_ROOT/node_modules" ]; then
	echo
	echo "node_modules is missing — local-path packages resolve their deps from the checkout."
	echo "Running: npm install"
	[ "$DRY_RUN" -eq 1 ] || ( cd "$REPO_ROOT" && npm install )
fi

run() {
	echo "+ $*"
	[ "$DRY_RUN" -eq 1 ] || "$@"
}

# mono-subagent replaced the third-party @tintinweb/pi-subagents dispatcher. Both
# register a tool named `Agent`, so a leftover install must go. This only
# points at it; it does not uninstall for you.
for legacy in "$HOME/.pi/agent/npm/node_modules/@tintinweb/pi-subagents" "$HOME/.pi/agent/npm/node_modules/@gotgenes/pi-subagents"; do
	if [ -d "$legacy" ]; then
		echo "warning: ${legacy#"$HOME/.pi/agent/npm/node_modules/"} is installed and conflicts with mono-subagent's Agent tool."
		echo "         Remove it: pi remove npm:${legacy#"$HOME/.pi/agent/npm/node_modules/"}"
	fi
done

for pkg in $CORE; do
	dir="$REPO_ROOT/packages/$pkg"
	[ -d "$dir" ] || { echo "error: missing $dir (is REPO_ROOT right?)" >&2; exit 1; }
	run pi install ${SCOPE[@]+"${SCOPE[@]}"} --approve "$dir"
done

echo
echo "done. Restart Pi, or /reload inside a running session, to pick up changes."
echo "Note: local paths are recorded in settings, not copied — re-run this script"
echo "      after adding/removing a package, and keep the checkout where it is."
