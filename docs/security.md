# Security

Settings > Security covers four things: how each server is locked down, keys pushed to your repositories, risky GitHub Actions workflows, and which layers of Dokploy use post-quantum key exchange. Owners and admins can open it. It isn't available on Dokploy Cloud.

## Security baseline

Every server, and the machine Dokploy runs on, gets the same lockdown without anyone pressing a button. It's on by default. Each piece runs on its own and reports its own result, so one that fails doesn't stop the rest.

| Piece | What it does |
| --- | --- |
| Firewall | Installs ufw if it's missing (apt, dnf or yum with EPEL, apk) and says so when it can't. Incoming traffic is denied by default, outgoing allowed. Each server only opens what it needs: 80 and 443 on servers that serve apps, Swarm ports over the mesh (on the host, only from the servers Dokploy manages), 4500 to Dokploy, the mesh's UDP port, and SSH from the mesh once the server is on it, rate-limited from anywhere otherwise. Published container ports get the `DOKPLOY-FW` chain in both `after.rules` and `after6.rules`, so Docker can't be reached around the firewall over IPv6 either. A server running firewalld is skipped. |
| SSH | Writes `/etc/ssh/sshd_config.d/10-dokploy-baseline.conf`: `PasswordAuthentication no`, `KbdInteractiveAuthentication no`, `PermitRootLogin prohibit-password`, `LoginGraceTime 30`. It leaves `MaxAuthTries` at OpenSSH's default, because an SSH agent with several keys offers them one by one and a low limit locks its owner out. It checks the file with `sshd -t` and only reloads sshd if it passes; otherwise it removes the file and reports why. Skipped when `sshd_config` doesn't include `sshd_config.d`. |
| fail2ban | An `sshd` jail: 5 failures in 10 minutes bans the address for an hour. Dokploy's own address and the mesh are never banned. Where the package manager has no fail2ban, the firewall's rate limit on SSH does the job. |
| Security updates | `unattended-upgrades` on Debian and Ubuntu, `dnf-automatic` with `upgrade_type = security` on Fedora, RHEL and friends. No reboots unless you pick a time under **Reboot after updates**. Alpine is skipped. |
| Kernel | `/etc/sysctl.d/90-dokploy-baseline.conf`, loaded with `sysctl --system`: SYN cookies, no ICMP redirects or source routing, martians logged, and reverse path filtering in loose mode (2), since strict mode drops replies on servers with Docker networks or a mesh. `ip_forward` is never touched; Docker needs it. |

### Password login

Before it turns passwords off, Dokploy reads the SSH log (`journalctl -u ssh -u sshd`, `/var/log/auth.log` or `/var/log/secure`). If anyone signed in with a password in the last 30 days, password login stays on for that server, the server is flagged on the Security page, and **Turn off password login** does it when you're ready.

### Rollback

The firewall and the SSH drop-in are the two pieces that can cut access, so before either changes the server saves the old iptables rules, `/etc/ufw` and any previous drop-in, and arms a rollback timer (two minutes). Dokploy then opens a fresh SSH connection and only cancels the timer if that works. If it doesn't, the old rules and sshd settings come back on their own.

### What happens on update

When Dokploy starts with a newer baseline than a server has, it applies it to each server one at a time, and to its own host last. The first time on a server it keeps what works:

- It lists what is open and in use: `ss` listeners and ports Docker publishes. With ufw already on and denying by default, its own rules already decide what's reachable, so only published container ports are added.
- Each of those ports gets an allow rule tagged `dokploy:kept` and shows up under **Open to the internet**, where you narrow it to the mesh or close it. Nothing in use is closed by the update itself.
- Your own ufw rules stay. Dokploy only adds and removes rules whose comment starts with `dokploy:`.

On the host, Dokploy runs inside a container, so the steps run in a short-lived privileged container on the host's network that enters the host with `nsenter`. Instead of a fresh SSH connection, Dokploy checks that its own web port and the host's SSH port still answer; if either stopped, it doesn't confirm and the rollback restores the old rules.

After the rollout, one report lists per server what changed, what was kept open and why, and anything skipped with the reason. It's on the Security page and goes to your notification channels as **Security baseline applied**, and to webhooks subscribed to `security.baseline`.

### Databases

A database with a published port is reachable over the mesh only. To open one to the internet on purpose, expand its server under **Security baseline** and press **Open to the internet**. The dialog warns you first, and the port is listed under **Open to the internet** from then on.

### Drift

Every hour, whether or not background jobs are on, Dokploy compares each server with what it applied: the firewall rules, the SSH and kernel files, fail2ban and automatic updates. By default it tells you what changed by hand (notification channels and the `security.drift` webhook). Set a server to **Put it back** and it applies the changed pieces again.

### Opting out

- Turn off **Apply the security baseline automatically** to stop the rollout for every server.
- Expand a server and turn on **Leave this server alone** for a server something else manages. Nothing already applied is undone.
- Switch single pieces off per server. To undo a piece by hand, remove its file (`10-dokploy-baseline.conf`, `90-dokploy-baseline.conf`, `dokploy-sshd.local`) or delete the ufw rules tagged `dokploy:`.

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
| Dokploy to servers (SSH) | Classical key exchange. The SSH library Dokploy uses (ssh2) has no post-quantum key exchange. The card counts servers set to connect over the mesh that have a mesh address, the same rule Dokploy uses to pick the address it connects to; that SSH runs inside the mesh tunnel. |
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

The `securityCenter` API routes are in the API reference. For leaked keys and workflows, agents get three tools:

- `list_leaked_keys`: findings with masked previews, never the key.
- `list_workflow_findings`: the newest audit of each workflow file.
- `audit_workflows`: audit a repository's workflows now.

The `baseline` API routes cover the security baseline. Agents get four tools, with the same rights and approvals as their key:

- `plan_security_baseline`: what would run on a server, the firewall rules and the ports kept open.
- `apply_security_baseline`: apply all pieces or some of them to servers, or to `host`.
- `list_open_ports`: ports kept open to the internet and databases opened on purpose.
- `set_open_port`: narrow a kept port to the mesh, close it or open it again.
