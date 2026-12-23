#!/usr/bin/env bash
# rehearse.sh <job> <attempt>: passes, fails or hangs as the file in docs/cases/
# says that this commit adds, in a line "<job>: <how>". Jobs: ci, deploy-ci,
# deploy. How: fail, or fail-once and hang-once for the first attempt only.
set -euo pipefail
job=$1 attempt=$2

how=
if [ "$job" = dispatch ]; then
	# Time to cancel it before its deploy begins.
	how=hang-once
else
	# HEAD^1 is main without this change, on main and in a pull request's test merge.
	while IFS= read -r file; do
		how=$(sed -n "s/^$job: //p" "$file")
	done < <(git diff --name-only --diff-filter=AM HEAD^1 HEAD -- docs/cases)
fi

echo "$job, attempt $attempt: ${how:-pass}"
case $how in
"") ;;
fail) exit 1 ;;
fail-once) [ "$attempt" != 1 ] ;;
hang-once) [ "$attempt" != 1 ] || sleep 600 ;;
*) echo "unknown: $how" && exit 1 ;;
esac
