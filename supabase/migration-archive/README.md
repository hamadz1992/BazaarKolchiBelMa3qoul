# Supabase migration source archive

This directory is a provenance archive, not a migration directory.

- `candidates/` contains unverified historical SQL sources copied byte-for-byte from the recorded commits.
- Never pass this directory to Supabase CLI or a migration runner.
- Candidate files retain their original historical filenames and version numbers; those numbers are not asserted to be applied versions.
- Only files under `supabase/migrations/` are part of the restored migration chain.
- `MANIFEST.json` records source commits, Git blob IDs, SHA-256 checksums, candidate/live-version relationships, unresolved versions and observed catalog effects.
- Unresolved records intentionally have no SQL files.

No production database operation is authorized by this archive.
