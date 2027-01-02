# Abort before Shopify CLI commands if shopify.app.toml differs from HEAD.
# A config link or sync can strip the committed file; D-109 requires the
# committed TOML to be intact before deploy, link or dev.
# D-113: also refuse an empty client_id, or one that differs from HEAD.
git diff HEAD --quiet -- shopify.app.toml
if ($LASTEXITCODE -ne 0) {
  Write-Output "shopify.app.toml differs from HEAD."
  Write-Output "Commit legitimate TOML changes before Shopify CLI commands run."
  Write-Output "Restore the committed file with: git checkout HEAD -- shopify.app.toml"
  exit 1
}

function Get-ShopifyAppClientId([string]$Text) {
  foreach ($line in ($Text -split "`r?`n")) {
    if ($line -match '^client_id = "([^"]*)"$') {
      return $Matches[1]
    }
  }
  return ""
}

$workingClientId = Get-ShopifyAppClientId (Get-Content -Raw shopify.app.toml)
$committedClientId = Get-ShopifyAppClientId (git show HEAD:shopify.app.toml | Out-String)

if ([string]::IsNullOrEmpty($workingClientId)) {
  Write-Output "shopify.app.toml client_id is empty."
  Write-Output "Restore the committed file with: git checkout HEAD -- shopify.app.toml"
  exit 1
}

if ($workingClientId -cne $committedClientId) {
  Write-Output "shopify.app.toml client_id differs from HEAD."
  Write-Output "Restore the committed file with: git checkout HEAD -- shopify.app.toml"
  exit 1
}
