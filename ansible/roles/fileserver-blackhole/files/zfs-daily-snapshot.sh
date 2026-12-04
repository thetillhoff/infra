#!/bin/bash
set -euo pipefail
LABEL="daily-$(date +%Y%m%d_%H%M%S)"
KEEP=7

for pool in hot cold; do
  zfs snapshot -r "${pool}@${LABEL}"
  zfs list -t snapshot -o name -s creation | \
    grep "^${pool}@daily-" | \
    head -n "-${KEEP}" | \
    xargs -r -n1 zfs destroy -r
done
