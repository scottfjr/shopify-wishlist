#!/bin/sh
# Abort before Shopify CLI commands if shopify.app.toml differs from HEAD.
# A config link or sync can strip the committed file; D-109 requires the
# committed TOML to be intact before deploy, link or dev.
if ! git diff HEAD --quiet -- shopify.app.toml; then
  echo "shopify.app.toml differs from HEAD."
  echo "Commit legitimate TOML changes before Shopify CLI commands run."
  echo "Restore the committed file with: git checkout HEAD -- shopify.app.toml"
  exit 1
fi
