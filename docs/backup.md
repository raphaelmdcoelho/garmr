# Backup and restore

## What is backed up

Garmr keeps everything in one SQLite file: Users and their password hashes, Client Apps (secrets sealed), Access, the audit log, and the sealed OIDC signing key. A backup is a consistent copy of that file, taken while Garmr is running (`VACUUM INTO`, which includes data still in the `-wal` file; a plain `cp` of `garmr.db` can miss it).

**Not in a backup:**

- `GARMR_SECRET_KEY`. Client App secrets and the signing key are sealed with it. A restore needs the same key, or Garmr refuses to start. Store the key somewhere other than next to the backups (a password manager), or the backups are no use if you lose the server.
The backup **does** contain Garmr's own sign-in sessions (hashed) and the OIDC provider's sessions, codes and tokens (sealed with the secret key). Restoring it would bring back sessions that were live when it was taken, including ones a User ended by signing out afterwards, so the restore steps below delete them.

## Nightly backup

Garmr writes `garmr-YYYYMMDDTHHMMSSZ.db` to `GARMR_BACKUP_DIR` at 03:00 UTC every night and keeps the newest 14. In Docker Compose that directory is `./backups` on the host (mounted at `/backups`). Files are readable by their owner only. If `GARMR_BACKUP_DIR` is unset Garmr logs a warning at start and makes no backups.

- **Copy the backups off the machine yourself** (rsync, rclone, your provider's snapshots). A backup on the same disk does not survive losing the disk.
- If the host directory is not writable by the container (it runs as user `node`, uid 1000), run `chown 1000:1000 backups` once. A failed night is logged and the next night tries again.
- Backup on demand (e.g. before an upgrade): `docker compose exec garmr node dist/cli.js backup`.

## Restore

1. Stop Garmr: `docker compose stop garmr`.
2. Pick a backup file from `./backups` and replace the live database with it. The `-wal` and `-shm` files of the old database must go too:

   ```sh
   docker compose run --rm --no-deps --entrypoint sh garmr -c \
     'rm -f /data/garmr.db /data/garmr.db-wal /data/garmr.db-shm && cp /backups/garmr-20261215T030000Z.db /data/garmr.db'
   ```

3. End every restored sign-in session and provider session, so nobody who signed out since the backup is signed in again:

   ```sh
   docker compose run --rm --no-deps --entrypoint node garmr -e \
     'new (require("node:sqlite").DatabaseSync)("/data/garmr.db").exec("DELETE FROM sessions; DELETE FROM oidc_state")'
   ```

4. Make sure `GARMR_SECRET_KEY` in `.env` is the key the backup was made with.
5. Start Garmr: `docker compose up -d garmr`, then sign in and check `/admin/clients` and `/admin/audit`.

Wrong key: Garmr fails at start with an authentication error from the signing-key check. Put the right key back; do not generate a new one, as that makes every sealed Client App secret unreadable (you would have to re-register every Client App).

## What has been tested

`test/backup.test.ts` covers the consistent copy (a plain file copy fails it), retention, the nightly schedule (including a failed night), the CLI path, and a restore into a fresh install: the User signs in, the Client App is there, the signing key is unchanged, and a wrong key fails. The Docker commands above were not run (the session-clearing statement is plain SQL on the same file).
