#!/usr/bin/env bash
set -euo pipefail

./config.sh --unattended --ephemeral --replace \
  --url "https://github.com/${RUNNER_REPO}" \
  --token "${RUNNER_TOKEN}" \
  --name "cairn-container-$(hostname)" \
  --labels cairn

exec ./run.sh
