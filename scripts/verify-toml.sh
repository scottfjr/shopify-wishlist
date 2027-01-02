#!/bin/sh
# Abort before Shopify CLI commands if shopify.app.toml differs from HEAD.
# A config link or sync can strip the committed file; D-109 requires the
# committed TOML to be intact before deploy, link or dev.
# D-113: also refuse an empty client_id, or one that differs from HEAD.
if ! git diff HEAD --quiet -- shopify.app.toml; then
  echo "shopify.app.toml differs from HEAD."
  echo "Commit legitimate TOML changes before Shopify CLI commands run."
  echo "Restore the committed file with: git checkout HEAD -- shopify.app.toml"
  exit 1
fi

read_client_id() {
  sed -n 's/^client_id = "\(.*\)"$/\1/p' "$1" | head -n 1
}

working_client_id=$(read_client_id shopify.app.toml)
committed_client_id=$(git show HEAD:shopify.app.toml | sed -n 's/^client_id = "\(.*\)"$/\1/p' | head -n 1)

if [ -z "$working_client_id" ]; then
  echo "shopify.app.toml client_id is empty."
  echo "Restore the committed file with: git checkout HEAD -- shopify.app.toml"
  exit 1
fi

if [ "$working_client_id" != "$committed_client_id" ]; then
  echo "shopify.app.toml client_id differs from HEAD."
  echo "Restore the committed file with: git checkout HEAD -- shopify.app.toml"
  exit 1
fi
