# 11: Nightly backup

**What to build:** A scheduled, consistent copy of the SQLite file to a location the operator controls, with a documented restore.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Backup is consistent while Garmr is running
- [ ] Runs nightly
- [ ] Restore procedure is documented and tested once

## Notes

- SQLite runs in WAL mode (set in `src/db.ts`), so a plain file copy can miss committed data held in the `-wal` file. Use `VACUUM INTO` or the SQLite online backup API, not `cp`.
