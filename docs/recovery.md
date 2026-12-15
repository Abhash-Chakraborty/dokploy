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
