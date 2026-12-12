# Blue-green deploys

A normal deploy updates the app's Swarm service in place: Swarm starts a new
task, then stops the old one. If the new version starts but answers with
errors, it already has the traffic. A blue-green deploy keeps the old version
serving until the new one has proved itself, and keeps the old one around
afterwards so you can go back in one click.

Turn it on in the app's Advanced tab, on the Blue-green deploys card. It is off
by default and only applies to applications, not Compose services.

## What happens on a deploy

1. The image builds as usual.
2. Instead of updating the service `<appName>`, Dokploy starts a second service
   `<appName>-next` with the new image and the same spec: environment,
   mounts, networks, replicas, resources and placement. It is built by the same
   code as a normal deploy, so the two can't drift. Traefik labels and
   published ports stay with the live copy.
3. Health check. Every task of the new copy must be running. If the app has a
   Swarm health check, that decides. Otherwise Dokploy starts a small
   container on `dokploy-network` and requests
   `http://<appName>-next:<port><health path>`, where the port is the first
   domain's port. Any status below 500 passes; three passes in a row are
   needed. If the timeout runs out, or the new copy crashes three times,
   Dokploy removes it, the live version is never touched, and the deploy
   fails with the reason in the deploy log and the failure notification.
4. Switch. In one locked write to the app's Traefik file, every domain's
   service moves from `http://<appName>:<port>` to `http://<appName>-next:<port>`.
   Only the host in each URL changes, so middlewares, TLS and paths stay as
   they are.
5. Keep warm. The old service keeps running for the minutes you set (10 by
   default). On the app's General tab, Switch back moves Traefik back to it
   at once and removes the new copy. Finish now skips the wait.
6. Finish. Dokploy updates `<appName>` to the new image with the normal
   rolling update while it has no traffic, waits until it is healthy, points
   Traefik back at it and removes `<appName>-next`. If that update fails,
   traffic stays on the new copy and the card says why; you can retry Finish
   now or switch back.

With Ask before switching on, the deploy stops after step 3. The deploy log
and the app page say Waiting for you, with a preview address: a temporary
Traefik route to the new copy on `<appName>-next.<base domain>` when Settings >
Defaults has a base domain, otherwise `next-<first domain>`. That host needs a
DNS record pointing at the server. Press Switch to move traffic or Cancel to
remove the new copy.

Domains added or edited while traffic is on the new copy point at the new copy
too. Edge forwarding keeps working because it forwards by host name to the
server's Traefik, which routes as above.

The keep-warm timer is stored in the database. When Dokploy restarts it
picks the timer up again; a finish that was running starts over; a health
check that was running is undone, so the live version keeps serving.

The first deploy of an app, and a deploy after the app moved to another
server, has no live copy to keep, so it starts the app directly.

## When it can't be used

The card lists what blocks it:

- Global mode or a job: there is no second copy to run.
- Ports published in host mode: only one copy can hold the port.
- No domain and no Swarm health check: there is nothing to check the new copy
  with.

And what to watch for:

- Ports published through the ingress network stay on the old copy until the
  deploy finishes.
- Volumes and bind mounts are shared by both copies while they run side by
  side. Two writers on the same SQLite file or upload folder can conflict.
- A new deploy can't start while traffic is on the new copy. Finish or switch
  back first. A deploy that arrives while a copy waits for you replaces it.
- During the keep time, if an old task restarts it may pick up the new image,
  since both copies use the same tag.

## Database migrations

Both versions run against the same database for a while, and you can switch
back after the new one has run its migrations. Write migrations so the old
version still works after them: add columns and tables first, stop using old
ones in a later release, and drop them only after that. A migration that
renames or drops something the old version reads breaks the old copy, and
with it Switch back.

## API and MCP

The `blueGreen` router has `status`, `save`, `switch`, `switchBack`, `finish`
and `cancel`, all keyed by `applicationId`. Reading needs deployment read
access; everything else needs the same permission as deploying. The MCP tools
`blue_green_status`, `blue_green_switch`, `blue_green_switch_back` and
`blue_green_finish` call the same procedures, and the assistant gets them
through the shared tool list.
