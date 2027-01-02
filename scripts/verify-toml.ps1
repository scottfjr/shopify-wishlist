# Abort before Shopify CLI commands if shopify.app.toml differs from HEAD.
# A config link or sync can strip the committed file; D-109 requires the
# committed TOML to be intact before deploy, link or dev.
git diff HEAD --quiet -- shopify.app.toml
if ($LASTEXITCODE -ne 0) {
  Write-Output "shopify.app.toml differs from HEAD."
  Write-Output "Commit legitimate TOML changes before Shopify CLI commands run."
  Write-Output "Restore the committed file with: git checkout HEAD -- shopify.app.toml"
  exit 1
}
