# DevOps access

Some parts of Dokploy can reach every server or lock everyone out. They sit behind DevOps access, on top of the normal role checks. Being an admin is not enough.

| Area | What it covers |
|---|---|
| Shell | Server and host terminals, container shells outside a service page, commands across servers, Ansible, host-level schedules, files inside containers and volumes |
| Network and security | Secure network (Tailscale, NetBird, Headscale rules), firewall, SSH and fail2ban settings, Traefik, tunnels, DNS connections |
| Platform | Dokploy server settings, servers, recovery, platform backups, cleanup, Docker objects, CI runner settings |
| Access and secrets | Grants, roles, single sign-on, SCIM, agents, revealing or exporting vault secrets |

Shell and the reads that expose files or the proxy environment are gated whole. In the other areas, admins can still look and only changes are gated.

## Who gets in

- The owner always can.
- Anyone else needs access the owner gives, under **Settings › DevOps access**:
  - **They ask, you approve.** The request names the areas, how long (30 minutes to 1 day) and why. The owner gets a notification and can shorten the time before approving.
  - **You give it.** For example, someone on call for the weekend.
  - **Until removed.** A standing DevOps mark.
- Time-boxed access ends by itself.
- Everyone but the owner confirms it's them (password, 2FA code or passkey) within the last 5 minutes before each use. A terminal asks before it connects.
- API keys and agents never get in, the owner's included. An AI tool works through the normal features.

Requests, approvals, grants and endings are in the audit log. Approvals and grants also send a notification.

## Adding a procedure

The areas are a list of tRPC paths in `packages/server/src/services/abhash/devops/index.ts`. A unit test fails when the list names a procedure that doesn't exist. A new procedure that belongs in an area has to be added to the list. WebSocket shells check it in `server/wss/authorize.ts`, and host schedules check it in `assertHostScheduleAccess`.
