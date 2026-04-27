param(
  [string]$Port = "8787",
  [string]$IssueKey = "DEMO-123",
  [switch]$DryRun = $false,
  [string]$WebhookToken = "dev-token",
  [switch]$UseCursorApplyPlaceholder = $true
)

$ErrorActionPreference = "Stop"

function Write-Step([string]$msg) {
  Write-Host ""
  Write-Host "==> $msg"
}

function Wait-Health([string]$url, [int]$timeoutSeconds = 15) {
  $deadline = (Get-Date).AddSeconds($timeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $r = Invoke-RestMethod $url -Method Get
      if ($r.ok -eq $true) { return }
    } catch {}
    Start-Sleep -Milliseconds 300
  }
  throw "Health check timed out: $url"
}

Write-Step "Building TypeScript"
npm run build | Out-Host

$env:PORT = $Port
$env:AUTOMATION_WEBHOOK_TOKEN = $WebhookToken
$env:AUTOMATION_DRY_RUN = $(if ($DryRun) { "true" } else { "false" })

if ($UseCursorApplyPlaceholder) {
  $env:CURSOR_APPLY_COMMAND = "node"
} else {
  Remove-Item Env:\CURSOR_APPLY_COMMAND -ErrorAction SilentlyContinue
}

Write-Step "Starting server (dist/server.js)"
$server = Start-Process -FilePath "node" -ArgumentList "dist/server.js" -PassThru -WindowStyle Hidden

try {
  Write-Step "Waiting for /health"
  Wait-Health "http://localhost:$Port/health"

  Write-Step "Generating payload.json (UTF-8, no BOM)"
  node tools/demo-payload.cjs | Out-File -Encoding utf8 -NoNewline payload.json

  Write-Step "Calling webhook"
  $headers = @{ "x-automation-token" = $WebhookToken }
  $resp = Invoke-RestMethod "http://localhost:$Port/webhooks/jira" `
    -Method Post `
    -Headers $headers `
    -ContentType "application/json" `
    -InFile payload.json

  $resp | ConvertTo-Json -Depth 8 | Out-Host

  Write-Step "Latest audit"
  Invoke-RestMethod "http://localhost:$Port/automation/audit?lines=5" | Out-Host

  Write-Step "Git summary"
  git status | Out-Host
  git log -5 --oneline | Out-Host
} finally {
  Write-Step "Stopping server (pid=$($server.Id))"
  Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
}

