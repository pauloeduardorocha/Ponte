#!/usr/bin/env bash
# Resolve a literal Restic selector and verify its metadata before restoring it.
ponte_recovery_snapshot() {
  local selector=$1 snapshots
  [[ "$selector" =~ ^[0-9a-f]{8,64}$ ]] || return 1
  # Restic 0.20 rejects combining explicit IDs with snapshot filters.
  if ! snapshots=$(restic snapshots --json "$selector"); then
    echo 'Unable to resolve the requested snapshot' >&2
    return 1
  fi
  jq -ce --arg selector "$selector" '
    if length == 1
      and (.[0].id | test("^[0-9a-f]{64}$") and startswith($selector))
      and .[0].hostname == "ponte"
      and ((.[0].tags // []) | index("ponte-database") != null)
      and (.[0].paths == ["/ponte.dump"] or .[0].paths == ["/ponte-v2.tar"] or .[0].paths == ["/ponte-v3.tar"])
    then .[0]
    else error("Snapshot must identify exactly one Ponte database backup")
    end
  ' <<<"$snapshots"
}
