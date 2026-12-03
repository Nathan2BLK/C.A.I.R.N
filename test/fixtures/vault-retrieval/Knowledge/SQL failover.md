---
type: gotcha
summary: Azure SQL failover groups can require manual DNS cache refreshes after a regional failover.
classification: restricted
topics: ["azure", "database"]
tags: [azure, sql, failover, dns]
updated: 2026-11-30
---
# SQL failover

## DNS cache

Flush stale application DNS caches after the SQL failover listener moves between regions.

## Validation

Confirm the read-write listener target before reconnecting workloads.
