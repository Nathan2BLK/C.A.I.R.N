# Starts one ephemeral, isolated CI runner in Podman. It takes one job, then the container is deleted.
# Usage: .\ci\runner\start-runner.ps1 [-Repo Nathan2BLK/cairn] [-Loop]
param(
  [string]$Repo = 'Nathan2BLK/cairn',
  [switch]$Loop
)
$ErrorActionPreference = 'Stop'
$image = 'cairn-ci-runner'
podman build -t $image $PSScriptRoot

do {
  $token = gh api -X POST "repos/$Repo/actions/runners/registration-token" --jq .token
  # No volume mounts, no host network tricks, no extra capabilities; the token lives only in this container's environment.
  podman run --rm --cap-drop=ALL --security-opt no-new-privileges --pids-limit 512 --memory 2g `
    -e RUNNER_REPO=$Repo -e RUNNER_TOKEN=$token $image
} while ($Loop)
