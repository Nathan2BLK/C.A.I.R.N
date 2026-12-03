---
type: procedure
summary: Diagnose Kubernetes readiness and liveness probe failures without restarting healthy pods.
classification: internal
topics: ["kubernetes", "operations"]
tags: [kubernetes, probe, readiness]
updated: 2026-12-01
---
# Kubernetes probes

## Readiness checks

Inspect the deployment readiness gate, endpoint slices, and the probe endpoint before changing replica counts.

## Rollout

Keep traffic on healthy pods while a rollout is incomplete.
