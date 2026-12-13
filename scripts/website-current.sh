#!/usr/bin/env bash
# Fails unless the checked-out WEBSITE_SHA is still what WEBSITE_ENV should run:
# current main for staging, the latest release for production.
set -euo pipefail
test "$(git rev-parse HEAD)" = "$WEBSITE_SHA"
if [ "$WEBSITE_ENV" = production ]; then
	# Production follows releases, so only a newer release supersedes this one.
	DITHERETTE_RELEASE_SHA="$WEBSITE_SHA" node scripts/release-plan.mjs current web
	DITHERETTE_RELEASE_SHA="$WEBSITE_SHA" node scripts/release-plan.mjs current npm
else
	git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main
	if [ "$(git rev-parse origin/main)" != "$WEBSITE_SHA" ]; then
		echo '::error::This website commit is superseded. Run CI on current main.'
		exit 1
	fi
fi
