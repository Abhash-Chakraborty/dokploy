# Security

Settings > Security covers three things: keys pushed to your repositories, risky GitHub Actions workflows, and which layers of Dokploy use post-quantum key exchange. Owners and admins can open it. It isn't available on Dokploy Cloud.

## Leaked keys

Every push to a repository the GitHub App can read is checked. Dokploy asks GitHub for the push's diff (the compare API, or the single commit for a new branch) and scans only the lines it adds. Removed lines and existing files aren't scanned.

It recognises:

| Kind | Severity |
| --- | --- |
| Private key blocks (RSA, EC, OpenSSH, PGP) | Critical |
| GitHub tokens (`ghp_`, `gho_`, `ghs_`, `ghu_`, `ghr_`, `github_pat_`) | Critical |
| AWS secret access keys | Critical |
| AWS access key IDs | High |
| Google Cloud service account keys (`private_key_id`), Google API keys | Critical, high |
| Azure storage account keys | Critical |
| Stripe live keys (`sk_live_`, `rk_live_`) | Critical |
| Slack tokens and webhooks | High |
| Twilio API keys, SendGrid keys | High, critical |
| OpenAI and Anthropic API keys | Critical |
| npm tokens, Dokploy API keys (`dkp_`) | Critical |
| Discord bot tokens and webhooks | High |
| Signed JWTs | Medium |
| `password=`, `secret=`, `token=` and similar with a random-looking value | Medium |

The last rule only fires when the value is at least 10 characters, mixes letters and digits, and has a Shannon entropy of 3.5 bits per character or more. Values that look like placeholders are skipped: `xxx`, `example`, `changeme`, `your_...`, `<...>`, `${{ ... }}`, `${VAR}`, `process.env`, and runs of one character.

What is stored for each finding: repository, the push's head commit, file, line, rule, severity, a masked preview such as `ghp_…a1b2`, and a fingerprint. The fingerprint is an HMAC of the key with a secret derived from this install's auth secret, so the same key found again is recognised without the key being stored. The key itself is never stored, shown or sent anywhere.

A finding is attributed to the push's head commit, not to the exact commit inside the push that added it. GitHub leaves out the patch for very large files, and those files aren't scanned.

When something new is found, the channels you pick under **Leaked key alerts** get a "Leaked key found" message with the repository, file, line, kind and links. A channel limited to some projects only hears about repositories that are deployed in one of them. Up to five findings are sent one by one per push; the rest are summed up in one message.

Revoke the key at its provider first, then mark the finding **Revoked**. **False positive** hides it from the open list. Both can be undone.

Turn off **Check pushes for leaked keys** to stop scanning. It's on by default for every connected repository.

Other code can call `scanTextForLeaks(text)` from `services/abhash/security/service.ts` to check any text, such as a job log, with the same rules and fingerprints.

## Workflow audit

When a push changes a file in `.github/workflows/`, Dokploy fetches the file at that commit and checks it. **Audit now** checks every workflow on a repository's default branch. Each finding has a severity, the line, a plain explanation and a fix.

| Check | Severity |
| --- | --- |
| Untrusted event fields (`github.event.issue.title`, pull request title, body and head ref, comment bodies, commit messages, `github.head_ref`, ...) pasted into `run:` or `actions/github-script` | Critical when outsiders can trigger the workflow, high otherwise; workflow_dispatch inputs are medium |
| `pull_request_target` or `workflow_run` that checks out the pull request's code | Critical |
| `permissions: write-all` | High, critical with `pull_request_target` or `workflow_run` |
| No top-level `permissions` | Low, medium with `pull_request_target` or `workflow_run` |
| Third-party action not pinned to a 40-character commit SHA | Medium |
| `actions/*` or `github/*` action at a tag, Docker action without a digest | Low |
| A secret in workflow-level `env` | Medium |
| `curl` or `wget` piped into a shell | Medium |
| A self-hosted or Dokploy runner in a public repository whose Dokploy CI settings allow fork pull requests | Critical |
| `ACTIONS_ALLOW_UNSECURE_COMMANDS` | High |
| A `workflow_run` job that downloads artifacts and then runs a script | High |
| A cache written in a `pull_request_target` workflow | Medium |

The audit reads the YAML and matches patterns. It doesn't follow reusable workflows or composite actions, and it can't tell whether an expression is used safely in every case.

### Block risky workflows

With **Block risky workflows** on, a queued job doesn't get a Dokploy runner when its workflow file has a critical finding at the commit the run uses. The job shows "Blocked: workflow has a critical finding" in the CI runners job list. If the file hasn't been audited at that commit, Dokploy audits it before deciding. If GitHub can't be reached, the job isn't blocked, so an outage at GitHub never stops CI. Jobs on GitHub-hosted runners aren't affected.

## AI workflow review

Off by default. With **AI workflow review** on and an AI provider set up under Settings > AI, each changed workflow file is sent to that provider with its diff. Keys and passwords are masked first with the same redactor the assistant uses. The prompt tells the model that the file is untrusted input and asks only for risks: exfiltration, injection, privilege and supply chain. Each risk comes back with a severity, title, explanation and lines.

The review shows under the audit, marked "AI review". It's a second opinion and can be wrong; it never blocks a job.

## Runner isolation

CI jobs run privileged Docker on the server that takes them. When a server that runs your apps also takes CI jobs, Settings > CI runners and the server list warn about it. A build-only server keeps a hostile job away from your apps.

## Post-quantum readiness

The **Quantum readiness** card lists each layer and its state.

| Layer | What Dokploy does |
| --- | --- |
| HTTPS to your apps | Writes `dokploy-tls-options.yml` into Traefik's dynamic folder: the default TLS option with `curvePreferences: [X25519MLKEM768, X25519, CurveP256]` and `minVersion: VersionTLS12`. |
| Server mesh | NetBird's Rosenpass adds post-quantum keys on top of WireGuard. |
| Dokploy to servers (SSH) | Classical key exchange. The SSH library Dokploy uses (ssh2) has no post-quantum key exchange. The card counts servers reached on a mesh address (100.64.0.0/10), where that SSH runs inside the mesh tunnel. |
| Secrets at rest | AES-256-GCM. Not at risk. |
| GitHub Actions secrets | Sealed with a libsodium sealed box, which GitHub requires. Dokploy can't change it. |
| SSH keys | Ed25519 signatures. Not a harvest-now risk: breaking a signature later doesn't decrypt recorded traffic. |

### HTTPS

Traefik accepts the name `X25519MLKEM768` from 3.5.0, its first release built with Go 1.24. Older Traefik rejects the whole TLS option over an unknown name, so Dokploy only writes the file for 3.5 and later. Traefik 3.5 and later already offer hybrid ML-KEM by default; the file pins it and raises the minimum to TLS 1.2, so clients that only speak TLS 1.0 or 1.1 stop connecting.

New installs and newly set up servers get the file when the bundled Traefik supports it. Existing installs don't change on their own: press **Turn on** for each server on the card. If another file in the dynamic folder already defines the default TLS option, Dokploy leaves it alone and says so. **Turn off** removes the file. Traefik picks up either change within seconds without a restart.

### Rosenpass

In Settings > Secure network, edit the NetBird provider and turn on **Post-quantum keys (Rosenpass)**. Servers joined after that run `netbird up --enable-rosenpass --rosenpass-permissive`. Permissive means peers without Rosenpass still connect, without the extra keys.

For servers already joined, use **Apply to joined servers** on the Security page. Each server's NetBird client goes down and up again in the background, so its mesh connection drops for a few seconds. **Check servers** reads `netbird status` on each joined server and shows whether Rosenpass is on.

## API and agents

The `securityCenter` API routes are in the API reference. Agents get three tools:

- `list_leaked_keys`: findings with masked previews, never the key.
- `list_workflow_findings`: the newest audit of each workflow file.
- `audit_workflows`: audit a repository's workflows now.
