# Rollouts

Each application picks a deploy strategy on the Deploy strategy card in its
Advanced tab. Compose services always deploy the usual way.

- **Rolling** (the default) updates the app's Swarm service in place: Swarm
  starts a new task, then stops the old one. If the new version starts but
  answers with errors, it already has the traffic.
- **Blue-green** keeps the old version serving until the new one has passed
  its health check, moves all traffic at once, and keeps the old one around
  so you can go back in one click.
- **Canary** starts the new version the same way, then gives it a growing
  share of traffic. Dokploy compares its errors and latency with the live
  copy's every 15 seconds. A copy that is clearly failing rolls back right
  away; one that is doing fine still waits out the whole step before the next.

Apps that had blue-green turned on before strategies existed keep Blue-green.
A strategy can't change while a deploy is moving traffic.

Every strategy can run a release command before traffic moves, and every
strategy drains: see the sections below.

## Blue-green: what happens on a deploy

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

## Canary: what happens on a deploy

1. to 3. Build, `<appName>-next` and the health check work exactly as for
   blue-green.
4. First step. In one locked write to the app's Traefik file, every domain's
   service becomes a weighted round robin. The original service moves,
   unchanged, to `<appName>-canary-live-<n>`; a twin with only the host
   changed becomes `<appName>-canary-next-<n>`; and `<appName>-service-<n>`
   splits between them, 95/5 for the default first step. Routers keep their
   names, so middlewares and TLS stay as they are. With Sticky sessions on,
   Traefik sets a cookie so each visitor stays on the copy they first
   reached.
5. Check. When the step's minutes are up (3 by default), Dokploy reads
   Traefik's access log for that window and counts, per copy, requests, 5xx
   answers and the p95 duration. The access log names the service that
   served each request (`<appName>-canary-next-<n>@file`) and the backend
   address (`<appName>-next:<port>`), which is how the two copies are told
   apart.
6. The step fails when the new copy's 5xx rate is above the larger of 1% and
   2x the live copy's rate, or its p95 is above 1.5x the live copy's and at
   least 20 ms slower. All four numbers are editable. The live copy's
   numbers only count when it served at least the minimum number of requests
   too (20 by default); otherwise only the 1% limit applies and latency isn't
   compared.
7. With fewer requests to the new copy than the minimum, the step can't be
   judged. By default the canary says "not enough traffic" and moves on;
   with Hold on low traffic it waits at the same weight and checks again.
8. A failed step puts the weights back to 100/0 in one write (the original
   service entries come back exactly), removes the new copy after the drain
   time, and marks the deployment failed with the numbers that decided it.
9. Otherwise the next weight applies: 25, then 50 with the defaults. When
   100 is next, every domain moves to the new copy in one write and the run
   finishes like blue-green: `<appName>` takes the new image without
   traffic, Traefik points back at it and `<appName>-next` goes away.

On the app's General tab the progress card shows the steps, a chart of the
traffic split over time and the numbers behind each check. Pause keeps the
current split until you press Resume, which starts the step over. Promote
now skips the remaining steps and finishes. Abort puts all traffic back on
the live copy and removes the new one. The deploy's own detail view keeps the
same timeline after the run ends.

The deploy itself returns once the first step is in place, so the deploy
queue isn't held for the whole canary. A new deploy can't start until the
canary has finished, rolled back or been aborted.

Request logs must be on (Web server settings > Requests) for the checks to
see anything; with them off every step counts as low traffic, and the card
says so. Traefik writes the access log in batches of 100 lines, so a very
quiet app may show fewer requests than it served. Checks read the log on the
host for apps on the Dokploy server, and the remote server's log for apps on
a remote server.

The current step, its start time and whether the canary is paused are stored
in the database. After a restart, a paused canary stays paused and a running
one checks its step when the step's time is up, or at once if that time has
passed.

## Release commands

A release command, such as `npm run migrate`, runs once per deploy after the
image is built and before any traffic moves: before `<appName>-next` starts
for blue-green and canary, and before the service update for rolling. It
runs as a one-off Swarm job, `<appName>-release`, with the new image and the
app's environment, networks, mounts and placement, as `sh -c "<command>"` (so
the image needs a shell). Its output goes to the deploy log. A non-zero exit,
or still running after the timeout (600 s by default), stops the deploy; the
live version is never touched. The job is removed either way.

## Draining

- Every application's tasks get 30 s to finish in-flight requests when Swarm
  stops them, unless the app sets its own stop grace period under Swarm
  settings (Docker's own default is 10 s). This is the one change to normal
  deploys: an app that never set a grace period now gets 30 s.
- When blue-green or canary moves traffic away from `<appName>-next` (switch
  back, finish, abort or a failed step), Dokploy waits the drain time (30 s
  by default) before removing it. The wait happens in the background; a new
  deploy of the same app waits for it.
- Rolling deploys reach the app through the Swarm service's virtual IP, which
  already stops sending new connections to a task once Swarm starts stopping
  it, so they need no extra Traefik setting.

## When two copies can't be used

The card lists what blocks blue-green and canary:

- Global mode or a job: there is no second copy to run.
- Ports published in host mode: only one copy can hold the port.
- No domain and no Swarm health check: there is nothing to check the new copy
  with.

And what to watch for:

- Ports published through the ingress network stay on the old copy until the
  deploy finishes.
- Volumes and bind mounts are shared by both copies while they run side by
  side. Two writers on the same SQLite file or upload folder can conflict.
- A new deploy can't start while traffic is on the new copy, or while a canary
  runs. Finish, switch back or abort first. A deploy that arrives while a copy waits for you replaces it.
- During the keep time, if an old task restarts it may pick up the new image,
  since both copies use the same tag.

## Backward-compatible migrations

With blue-green and canary both versions run against the same database for a
while, and you can switch back or abort after the new one has run its
migrations, whether a release command or the app's own start ran them. Write migrations so the old
version still works after them: add columns and tables first, stop using old
ones in a later release, and drop them only after that. A migration that
renames or drops something the old version reads breaks the old copy, and
with it Switch back.

## API and MCP

The `blueGreen` router has `status`, `save` (strategy, health check, keep
time, canary steps and thresholds, release command, drain time), `switch`,
`switchBack`, `finish`, `cancel`, and for canaries `pause`, `resume`,
`promote` and `abort`, all keyed by `applicationId`; `timeline` takes a
`deploymentId`. Reading needs deployment read access; everything else needs
the same permission as deploying. The MCP tools `blue_green_status`,
`blue_green_switch`, `blue_green_switch_back`, `blue_green_finish`,
`rollout_status`, `rollout_pause`, `rollout_resume`, `rollout_promote` and
`rollout_abort` call the same procedures; the ones that move traffic are
marked destructive.
