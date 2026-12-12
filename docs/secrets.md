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
