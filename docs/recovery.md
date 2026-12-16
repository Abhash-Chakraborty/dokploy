# Recovery

If the Dokploy server is lost, a new one can be brought back from its
backups with two things: the keys to the backup bucket and one master key.

A Dokploy backup holds the database and `/etc/dokploy`, but not the keys that
decrypt what's inside: the vault keyring, the database encryption keys and
the auth secret. Without them the backup restores, but vault secrets,
encrypted settings and two-factor sign-in don't work. Recovery keeps those
keys next to the backup, sealed with a key only you hold.

## Setting it up

Settings, Recovery, "Set up recovery". Only the organization owner can do
this.

Recovery always uses the bucket the Dokploy backup goes to (Backups,
Dokploy itself), so turn that backup on first. If the backup later moves to
another bucket, the page offers to move recovery with it.

1. Dokploy makes a master key and shows it once. It starts with
   `AGE-SECRET-KEY-1`. Save it in your password manager, tick "I saved it",
   and click "Turn on recovery".

The server keeps only the public half. From then on Dokploy writes:

- `<backup>.zip.keys.age` next to every Dokploy backup, right after it is
  uploaded. It holds the keys as they were for that backup, the counts the
  restore shows, and the backup encryption key if the destination encrypts
  backups.
- `dokploy-recovery/recovery.json.age`, rewritten within seconds whenever a
  key changes (a new keyring, a rotated encryption key, a changed
  destination), with retries and a notification if it keeps failing. A
  backup made before recovery was set up is restored with this one.

Both are [age](https://age-encryption.org) files. Anyone with the bucket keys
sees only ciphertext. Lost bucket keys are not a problem: make new ones at
the storage provider.

"New master key" replaces the key and reseals `dokploy-recovery/` with it.
Bundles next to older backups stay sealed with the old key, so keep the old
one until those backups expire. Backup retention deletes a
`.keys.age` file together with its backup.

## Restoring

On the new server, install Dokploy and open it. Instead of creating the admin
account, click "Restore from a backup". On a running server the owner finds
the same wizard under Settings, Recovery.

1. **Connect the bucket.** Storage type, endpoint, bucket, access keys.
2. **Pick a backup.** Newest first; "keys sealed" marks backups with their
   own key bundle.
3. **Paste the master key.** Dokploy opens the bundle before going on, so a
   wrong key stops here and nothing is touched.
4. **Check what comes back.** Projects, services, servers and secrets in the
   backup.
5. **Restore.** Dokploy downloads the backup, restores the files and the
   database, then puts the keys back: the database keys in
   `/etc/dokploy/encryption.key`, the vault keyring in
   `/etc/dokploy/abhash/vault-keyring.json`, and the two-factor secrets
   re-encrypted for this server's auth secret.
6. **Done.** Sign in with an account from the backup.

The master key is used for the restore and not saved.

After the restore:

- Remote servers reconnect with the SSH keys from the backup. If a server
  stays offline, check it can reach the new IP address.
- Redeploy the apps that ran on the Dokploy machine itself. Their volumes are
  not in the Dokploy backup; restore them from their own backups.
- Point DNS at the new server if its IP address changed.

The wizard is open only while the server has no owner, which is the same
window in which anyone could create the owner account, and afterwards only to
the owner.

## Without Dokploy

The files open with the `age` command line tool and the master key saved as
`key.txt`:

```sh
rclone copy :s3:<bucket>/<prefix>/webserver-backup-<date>.zip.keys.age .
age -d -i key.txt webserver-backup-<date>.zip.keys.age > keys.json
```

`keys.json` has `authSecret`, `encryptionKey`, `databaseKeys`,
`vaultKeyring` and `backupEncryptionKey`. `dokploy-recovery/recovery.json.age`
has the same keys under `fields`, with the steps in `notes`.

## Encrypting backups with the master key

Backups, S3 storage, the key icon on a destination. "Encrypt with the master
key" locks every backup to that destination with age before it leaves the
server: database dumps, compose databases, volume archives and Dokploy's own
backup. The objects get a `.age` suffix. Dokploy holds only the public key, so
it can make backups but can't open them.

A destination can use its own key instead, for a project whose backups the
master key shouldn't open. Paste its public key (`age1…`); the secret half
stays wherever you keep it.

Servers install the `age` package the first time they need it (Ubuntu and
Debian ship it). A server that can't install it fails the backup with that
reason instead of uploading it unencrypted. Existing backups stay as they
were, and the older rclone encryption (`.bin` files) still restores with its
stored key.

A restore of a `.age` file asks for the key. It is checked against the file's
header first, so a wrong key stops before anything is touched, and it never
lands on disk: it reaches the server on the SSH channel's stdin and age reads
it from a pipe. To open one by hand:

```sh
rclone cat :s3:<bucket>/<prefix>/<app>/<file>.sql.gz.age | age -d -i key.txt | gunzip > dump
```

## Verifying a backup

Each backup has a Verify button. It restores the newest file into something
that never touches live data and removes it again, pass or fail:

- Postgres, MySQL, MariaDB and MongoDB dumps go into a scratch database next
  to the live one, which must come back with at least one table or
  collection.
- Volume archives go into a new Docker volume. Verify counts the files and
  runs `PRAGMA integrity_check` on any SQLite file in it.
- Dokploy's own backup is unpacked in a temp folder and must hold a
  PostgreSQL dump and the `filesystem` folder.

The result shows next to the backup. Once a month a check that needs no key
looks at the newest file of every enabled backup: it must exist, be younger
than its schedule allows, not be empty and, for `.age` files, start with the
age header. A failure is sent through the backup's usual notifications. The
check runs on the job engine, so it needs background jobs turned on.
