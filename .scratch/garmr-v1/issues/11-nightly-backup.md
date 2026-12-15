# 11: Nightly backup

**What to build:** A scheduled, consistent copy of the SQLite file to a location the operator controls, with a documented restore.

**Blocked by:** 01

**Status:** done

- [x] Backup is consistent while Garmr is running
- [x] Runs nightly
- [x] Restore procedure is documented and tested once

## Notes

- SQLite runs in WAL mode (set in `src/db.ts`), so a plain file copy can miss committed data held in the `-wal` file. Use `VACUUM INTO` or the SQLite online backup API, not `cp`.
- Done: `src/backup.ts`. `backupTo(db, dir)` uses `VACUUM INTO` (consistent, includes the WAL) into a 0600 file, renamed into place when complete (`garmr-YYYYMMDDTHHMMSSZ.db`), then keeps the newest 14 and ignores other files. `startBackupSchedule` runs it at 03:00 UTC, logs a failed night and carries on, and stops when Garmr closes.
- Scheduled inside Garmr (`GARMR_BACKUP_DIR`; Docker mounts `./backups` at `/backups`). No backups and a warning when it is unset. `garmr backup [dir]` takes one on demand, so host cron is also possible.
- Restore procedure: `docs/backup.md`. Restore needs the same `GARMR_SECRET_KEY` (not in the backup). Tested once at application level (`test/backup.test.ts`); the Docker commands in the doc were not run.
- `shortcut:` the time (03:00 UTC) and retention (14) are constants; make them settings if you need other values. Backups stay on the host until you copy them away.
- Review fixes: the schedule works from the scheduled time (a timer firing a millisecond early no longer makes a second backup, and a night missed while the machine slept is skipped), a failed run removes its `.partial` file, `garmr backup` refuses to create a missing database, the schedule starts after the server is listening, and the restore steps clear restored sign-in sessions.
