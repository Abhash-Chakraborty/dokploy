# Secrets and access

How Dokploy keeps environment variables, vault secrets and stored credentials,
and who gets to see them.

## Names and values are separate rights

Variables have three rights per level (service, environment, project):
`read`, `write` and `reveal`.

- `read` shows which variables exist. Values come back as `••••`.
- `write` lets you add, change and remove variables. A line you send back as
  `KEY=••••` keeps the stored value, so saving without `reveal` never wipes
  anything.
- `reveal` shows values. Every reveal is written to the audit log.

Owners, admins and members have all three. Custom roles that could read
variables before this change were given `reveal` by migration 0260, so nobody
lost access. The Viewer and Deployer bindings don't have it.

Values are masked in every API response by default, for everyone. The env
editor asks for them only when you press the eye, through `secrets.reveal`.
The assistant, MCP tools and API keys go through the same API and the same
checks; agent keys never get values at all.

## Vault access lists

Each vault secret can have an access list with three levels: can use, can
see the value, can manage. Entries are people, roles or projects.

- No list: anyone who reaches the secret's scope can use and manage it, as
  before. Only the owner reveals values.
- With a list: only listed entries get in (owners and admins always do).
  A person on the list gets the secret even outside their usual scope, which
  is how you share one key with a contractor.
- A project on any list also limits deploys: services in other projects can't
  resolve the secret.

## Hard-coded keys

The service page scans what Dokploy holds (compose files, Dockerfile text,
build args, commands) and, on request, the GitHub repository. "Move to
variable" swaps the literal for `${NAME}` and stores the value in the service
env or the vault. For repository code it opens a pull request that reads the
value from the environment. The key stays in git history, so rotate it at the
provider afterwards.

## Encryption at rest

Variables, SSH keys and stored credentials are encrypted with AES-256-GCM. The
key comes from `ENCRYPTION_KEY` (or `BETTER_AUTH_SECRET` when that isn't set).

"Rotate encryption key" in Settings, Vault:

1. Shows a dry run: how many values in which columns.
2. Writes a new key to `encryption-keyring` in the Dokploy data folder as a
   decrypt-only key, so values stay readable if anything stops halfway.
3. Re-encrypts every value in one database transaction.
4. Makes the new key active, keeps the previous rotated key for decrypting
   values written during the run, and rewraps the vault's data keys under a
   new master key.
5. Records the rotation (counts only) in the audit log.

If the transaction fails, nothing changes and the keyring file is restored.
Backups taken before a rotation still need the old key; download it from the
backup settings first if you keep them.

Nothing is unbreakable. Someone with root on the server can read the key file
and the database. The layers are there so that one leak (a database dump, an
API key, a screen share) isn't everything.

## Keeping a copy in 1Password

If the Dokploy server is lost, its backups restore everything except the keys
that decrypt them: the vault keyring, the database keys and the auth secret
live only on the server. Settings, Vault, Secrets providers can keep a copy of
them in 1Password, so a restore never depends on the server that died.

1. In 1Password, create a vault for it (for example "Server Recovery") that
   only admins can open, and a service account with read and write access to
   that vault only (Developer, Service Accounts).
2. Add a 1Password provider in Dokploy with "Service account token" and paste
   the token. No Connect server is needed.
3. On the provider, choose "Keep a copy here", pick the vault, and choose what
   to copy: the recovery keys, every vault secret, or both.

Dokploy writes the copy the moment something changes: a secret is created,
edited, restored or deleted, a key is rotated, or backup storage changes.
There is no timer. If 1Password can't be reached, Dokploy tries again after
30 seconds, then waits twice as long each time up to an hour, and keeps
trying after a restart. After three failed tries the "Secret provider copy
failing" notification goes out once, and again when it works.

Each secret becomes a secure note titled with its name and scope, tagged
`Dokploy/<project>`. Deleted secrets are archived in 1Password, not deleted.
Edit secrets in Dokploy: changes made in 1Password are overwritten.

The recovery item has the restore steps in its notes. Only the organization
owner can turn the copy on, change it or stop it.

## Keeping an encrypted copy in the backup bucket

Without a password manager that Dokploy can write to, the same copy can go
to the bucket the backups already use, encrypted with
[age](https://age-encryption.org). Vault, Settings, Recovery copy:

1. Pick the backup destination.
2. Click "New key". Dokploy shows the private key (`AGE-SECRET-KEY-1…`)
   once and keeps only the public key. Store the private key in your
   password manager, tick "I saved it", and start copying. If you already
   have an age key, paste its public key (`age1…`) instead.

Dokploy writes one file per item to `dokploy-recovery/` in that bucket, on
every change, with the same retries and notification as the 1Password copy.
Deleted secrets have their file removed. Anyone with the bucket keys sees
only ciphertext; the private key is never on the server.

### Restoring from it

On any machine with [age](https://github.com/FiloSottile/age) installed and
the private key saved as `key.txt`:

```sh
rclone copy :s3:<bucket>/dokploy-recovery ./recovery   # or download them from the bucket's web console
age -d -i key.txt recovery/recovery.json.age > recovery.json
```

`recovery.json` has the restore steps in `notes` and the values in `fields`:

| Field | Where it goes on the new server |
|---|---|
| `auth_secret` | the Docker secret `dokploy_auth_secret` |
| `encryption_key` | `ENCRYPTION_KEY`, the same way, if present |
| `database_keys` | `/etc/dokploy/encryption.key`, root, mode 400 |
| `vault_keyring` | `/etc/dokploy/abhash/vault-keyring.json`, root, mode 400 |

The `destination-<id>.json.age` files hold each backup destination's
endpoint, bucket and keys, including its backup encryption key. Decrypt them
the same way, add the destination to the new Dokploy, and restore the
Dokploy backup from it.
