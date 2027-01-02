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

# Capture only the quoted value. A trailing comment must not fill an empty
# client_id. Strip CR so a clean CRLF checkout still extracts the value.
working_client_id=$(tr -d '\r' < shopify.app.toml | sed -n 's/^client_id = "\([^"]*\)"$/\1/p' | head -n 1)
committed_client_id=$(git show HEAD:shopify.app.toml | tr -d '\r' | sed -n 's/^client_id = "\([^"]*\)"$/\1/p' | head -n 1)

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
