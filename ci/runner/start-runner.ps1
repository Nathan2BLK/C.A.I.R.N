# Starts one ephemeral, isolated CI runner in Podman. It takes one job, then the container is deleted.
# Usage: .\ci\runner\start-runner.ps1 [-Repo owner/name] [-Loop]   (default: $env:CAIRN_CI_REPO)
param(
  [string]$Repo = $env:CAIRN_CI_REPO,
  [switch]$Loop
)
$ErrorActionPreference = 'Stop'
if (-not $Repo) { throw 'Give -Repo owner/name or set CAIRN_CI_REPO.' }
$image = 'cairn-ci-runner'
podman build -t $image $PSScriptRoot

do {
  $token = gh api -X POST "repos/$Repo/actions/runners/registration-token" --jq .token
  # No volume mounts, no host network tricks, no extra capabilities; the token lives only in this container's environment.
  podman run --rm --cap-drop=ALL --security-opt no-new-privileges --pids-limit 512 --memory 2g `
    -e RUNNER_REPO=$Repo -e RUNNER_TOKEN=$token $image
} while ($Loop)
