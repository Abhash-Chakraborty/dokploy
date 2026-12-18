# DevOps access

Some parts of Dokploy can reach every server or lock everyone out. They sit behind DevOps access, on top of the normal role checks. Being an admin is not enough.

| Area                 | What it covers                                                                                                                                                  |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell                | Server and host terminals, container shells outside a service page, commands across servers, Ansible, host-level schedules, files inside containers and volumes |
| Network and security | Secure network (Tailscale, NetBird, Headscale rules), firewall, SSH and fail2ban settings, Traefik, tunnels, DNS connections                                    |
| Platform             | Dokploy server settings, servers, recovery, platform backups, cleanup, Docker objects, CI runner settings                                                       |
| Access and secrets   | Grants, roles, single sign-on, SCIM, agents, revealing or exporting vault secrets                                                                               |

Shell and the reads that expose files or the proxy environment are gated whole. In the other areas, admins can still look and only changes are gated.

## Who gets in

- The owner always can.
- Anyone else needs access the owner gives:
  - **They ask, you approve.** The request names the areas, how long (30 minutes to 1 day) and why. They can ask from wherever something is locked, or under **Settings › DevOps access**. The owner sees it under the bell and can approve or decline it there, or shorten the time on the DevOps access page first.
  - **You give it.** For example, someone on call for the weekend.
  - **Until removed.** A standing DevOps mark.
- Time-boxed access ends by itself.
- Everyone but the owner confirms it's them (password, 2FA code or passkey) within the last 5 minutes before each use. A terminal asks before it connects.
- API keys and agents never get in, the owner's included. An AI tool works through the normal features.

Requests, approvals, grants and endings are in the audit log. Requests and grants also go to the notification channels.

## What people without access see

- **Settings > DevOps access** is in everyone's sidebar. Members ask for access there and see their own requests and grants.
- Terminal and file-browser buttons, and server access, show a lock. Pressing one opens a short form to ask the owner, with the area already picked.
- The Terminal page shows the same form instead of a shell.
- Pages where some changes are locked (firewall, Traefik, servers, members and others) show a line saying so, with an **Ask for access** button.
- Anything else that is refused opens the same form. The API marks these refusals with `data.devopsArea`.
- If they already asked, they see that the request is waiting instead.

## The bell

The bell lists what someone should look at, for each person:

- DevOps requests (owner), and the answer, a direct grant, or access ending (the person it is about).
- Failed builds, crash loops, failed schedules, failed backups, CI failures and leaked keys, for owners, admins and members who can open the project.
- Server, security, access and vault warnings, such as a disk almost full, a server offline, firewall drift, a role change or 2FA turned off, for owners and admins.

Routine successes stay out. Which events go in, for whom and how urgent, is the `inbox` field in `packages/server/src/services/abhash/notifications/catalog.ts`. Items are kept for 30 days.

## Adding a procedure

The areas are a list of tRPC paths in `packages/server/src/services/abhash/devops/index.ts`. A unit test fails when the list names a procedure that doesn't exist. A new procedure that belongs in an area has to be added to the list. WebSocket shells check it in `server/wss/authorize.ts`, and host schedules check it in `assertHostScheduleAccess`.
