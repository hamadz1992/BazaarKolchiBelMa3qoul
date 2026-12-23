# Supabase migration reconciliation status

## Scope

This PR is Git-only. It restores four migrations whose historical filename version and source file match exactly, archives nine candidate SQL sources outside `supabase/migrations`, and records eleven live versions as unresolved. It does not repair or rewrite the production migration history.

## Restored exact files

| Live version | File | Historical source commit |
|---|---|---|
| `202612080001` | `202612080001_sync_events.sql` | `50bd801ae926161bceb669cfbc3383d5b3e5c41a` |
| `202612080002` | `202612080002_relay_sequence_rpc.sql` | `50bd801ae926161bceb669cfbc3383d5b3e5c41a` |
| `202612080003` | `202612080003_mobile_bootstrap_barrier.sql` | `50bd801ae926161bceb669cfbc3383d5b3e5c41a` |
| `20261209000100` | `20261209000100_mobile_sync_relay.sql` | `50bd801ae926161bceb669cfbc3383d5b3e5c41a` |

## Archived candidates

Nine files are copied byte-for-byte to `supabase/migration-archive/candidates/`. Their full source commit, original path, Git blob ID, SHA-256 and observed catalog effects are in `supabase/migration-archive/MANIFEST.json`.

The candidate definitions have been compared read-only with the live catalog. Relevant tables, functions, columns and indexes exist for each candidate family. This establishes that the catalog contains effects consistent with the candidate definitions; it does not prove that a candidate file produced a particular live migration row. In particular, the duplicate live `cloud_auth_rate_limit_rpcs` names cannot be uniquely mapped to the single candidate file.

## Unresolved versions

The manifest records eleven unresolved versions: nine operational/grant versions plus `20261222145220_admin_activation` and `20261222150008_remove_owner_platform_admin_tables`. No synthetic SQL was created. For each row, the manifest records only what the read-only catalog inspection could establish; absence of a named object is not proof of historical non-execution.

## Isolated PostgreSQL CI

`.github/workflows/supabase-relay-migrations-isolated.yml` starts a fresh PostgreSQL 16 service on the GitHub-hosted runner, creates only the three Supabase role names required by these SQL files, and applies the four restored Relay files in order. It asserts the expected tables, RPCs, RLS flags and role grants. It uses no project secrets, Supabase URL, local shop database or production connection.

## Production immutability

The before/after read-only production checks were identical. The production catalog fingerprint recorded during the reconciliation audit was:

`3f8008bd396ad48f763b4897885bdb74b1dc53522b6dc4b1e11bb5a1b6c35bd2`

The ordered 38-row migration-history SHA-256 was also identical before and after: `7141fbe8390ca393d0c48af0d9b8ed73556980d6e5e391e5e64396bb42fc8a8f`.

It covered 908 catalog objects in the inspected `public` and `extensions` scope (columns, indexes, functions, policies, constraints and triggers). The PR review process must repeat the same read-only fingerprint and compare the ordered 38 migration-history rows before and after the Git-only change. This is a scoped catalog fingerprint, not a full physical database dump.

## Explicit exclusions

No `migration repair`, `db push`, `db pull`, `migration up`, production SQL write, Edge Function deployment, or Pages deployment is part of this PR. PR #89 and PR #93 are untouched. Atomic pairing and device signing-key work are out of scope pending separate approval.
