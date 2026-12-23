#!/usr/bin/env bash
# The throwaway repository for check-ship.ts, made from rehearsal/. It uses the
# login of `gh`, which must be an admin there and have the scopes repo and workflow.
#
#   rehearsal-repo.sh create <owner>/tasky-rehearsal
#   rehearsal-repo.sh bypass-on <owner>/tasky-rehearsal <the App's id>
#   rehearsal-repo.sh bypass-off <owner>/tasky-rehearsal
#
# Without these arguments it does nothing. It changes no repository of another name.
set -euo pipefail
usage() { sed -n '5,7s/^# *//p' "$0" >&2; exit 2; }
what=${1:-} repo=${2:-} app=${3:-}
[[ $repo =~ ^[A-Za-z0-9-]+/tasky-rehearsal$ ]] || usage
here=$(cd "$(dirname "$0")" && pwd)

create() {
	# Public, as the real one: rulesets and an environment's branches cost money in a private one.
	gh repo create "$repo" --public --description "Throwaway: nothing in here is real"

	# Before the first push, whose Deploy would make an environment without a rule.
	gh api -X PUT "repos/$repo/environments/test" --input - >/dev/null <<-'JSON'
		{"deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
	JSON
	gh api -X POST "repos/$repo/environments/test/deployment-branch-policies" -f name=main -f type=branch >/dev/null

	local tmp
	tmp=$(mktemp -d)
	# shellcheck disable=SC2064 # its value now
	trap "rm -rf '$tmp'" EXIT
	cp -R "$here/rehearsal/." "$tmp"
	printf '%s\n' "$repo" >"$tmp/REHEARSAL"
	git() { command git -C "$tmp" -c user.name=rehearsal -c user.email=rehearsal@example.com -c core.autocrlf=false -c credential.helper= -c 'credential.helper=!gh auth git-credential' "$@"; }
	git init --quiet --initial-branch=main
	# Two commits with different workflow files: a branch from the first has to take in the second.
	echo '# The first version.' >>"$tmp/.github/workflows/ci.yml"
	git add -A
	git update-index --chmod=+x rehearse.sh
	git commit --quiet -m "chore: first"
	git branch before
	sed -i '$d' "$tmp/.github/workflows/ci.yml"
	git commit --quiet -m "ci: second" -- .github/workflows/ci.yml
	git push --quiet "https://github.com/$repo.git" main
	git push --quiet "https://github.com/$repo.git" before

	# As on the real repository (docs/ai-workflow-phase3-plan.md §6). 15368 is GitHub Actions.
	gh api -X POST "repos/$repo/rulesets" --input - >/dev/null <<-'JSON'
		{
		  "name": "main", "target": "branch", "enforcement": "active", "bypass_actors": [],
		  "conditions": {"ref_name": {"include": ["refs/heads/main"], "exclude": []}},
		  "rules": [
		    {"type": "deletion"},
		    {"type": "non_fast_forward"},
		    {"type": "pull_request", "parameters": {"required_approving_review_count": 0, "dismiss_stale_reviews_on_push": false, "require_code_owner_review": false, "require_last_push_approval": false, "required_review_thread_resolution": false}},
		    {"type": "required_status_checks", "parameters": {"strict_required_status_checks_policy": true, "required_status_checks": [
		      {"context": "typecheck, lint, unit + DB/bucket tests, audit", "integration_id": 15368},
		      {"context": "runner typecheck, tests, audit", "integration_id": 15368},
		      {"context": "Playwright (guards, spikes, live)", "integration_id": 15368}
		    ]}}
		  ]
		}
	JSON
	echo "Made https://github.com/$repo. Now install the App on it."
}

bypass() {
	local id new
	id=$(gh api "repos/$repo/rulesets" --jq '.[] | select(.name == "main") | .id')
	# All of it goes back: GitHub doesn't say what becomes of a field that is left out.
	new=$(gh api "repos/$repo/rulesets/$id" --jq "{name, target, enforcement, conditions, rules, bypass_actors: [$1]}")
	gh api -X PUT "repos/$repo/rulesets/$id" --input - --jq '"On the bypass list: \(.bypass_actors | length). Rules: \(.rules | length)"' <<<"$new"
}

case $what in
create) create ;;
bypass-on)
	[[ $app =~ ^[1-9][0-9]*$ ]] || usage
	bypass "{\"actor_id\": $app, \"actor_type\": \"Integration\", \"bypass_mode\": \"always\"}"
	;;
bypass-off) bypass "" ;;
*) usage ;;
esac
