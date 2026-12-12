# Servers

## Add servers to a cluster

A cluster is a Docker Swarm. Its manager is the Dokploy server, or a remote
server when you open the cluster page of that server. Every other machine
joins as a worker or a manager.

Open Settings > Cluster, then Add node. The Your servers tab joins a server
you already connected to Dokploy in one step:

1. Pick the server and a role. Workers run containers; managers also keep the
   cluster's state, so keep their number odd.
2. Check the manager address. It is filled in with the address the manager
   advertises. If the server only reaches the manager over a private or mesh
   network, such as NetBird's 100.x addresses, enter that address instead.
3. Join. Dokploy connects over SSH, runs `docker swarm join` with the
   cluster's token, waits until the node is Ready and labels it
   `dokploy.server=<serverId>` so placement rules can target it.

A server Dokploy sets up starts in a swarm of its own, and a machine can only
be in one swarm. Dokploy refuses to join such a server unless you turn on
"Leave its current swarm first", and even then only when that swarm has one
node, runs no Swarm services and the server holds no Dokploy services. Move
its services off first (below). After it leaves, re-run setup on it so
Traefik attaches to the cluster's network.

Joining moves nothing. Services already on the server stay there. An app only
spreads onto the new node once it runs more than one replica or has high
availability turned on (the app's Advanced > Cluster tab).

The Worker and Manager tabs still show the command to run by hand, for
machines that aren't Dokploy servers. Every node needs the same CPU
architecture, and ports 2377/tcp, 7946/tcp+udp and 4789/udp open between the
nodes.

For deploys that keep the old version serving until the new one is healthy,
see [blue-green.md](blue-green.md).

## Move services between servers

Each service page has a move button: it stops the service, copies its
volumes and bind mounts to the other server, recreates its file mounts and
Traefik routes, and deploys it there. If a step fails before the switch, the
service starts again where it was.

To empty a whole server, open Servers and use Move all services on its row.
Pick the services (all are ticked), the server to move them to, and whether to
delete the old volumes after each move. Dokploy moves them one at a time as a
background job and keeps going when one fails; the dialog shows each service
as waiting, moving, done or failed with the error. You can close it and come
back. With background jobs turned off the move runs inside Dokploy itself, so
a restart of Dokploy stops it; services that hadn't started stay where they
were.

Agents and scripts can do the same with the `fleet.evacuate` endpoint or the
`move_all_services` MCP tool, and read progress from `fleet.evacuation`.

## A server just for databases

For several database servers, use the database pool (Servers > Database pool):
new databases go to the member with the most room. See [scale.md](scale.md),
which also covers moving databases with little downtime, read replicas and
apps that scale on load.

With a single database server, add the machine as a server, then under
Settings > Defaults set "New databases go to" to it. The create-database dialog picks that server for you, and API
calls that don't name a `serverId` use it too, except libSQL, whose API
requires one. Passing `serverId: null` still means the Dokploy server.

Dokploy runs each database as a single container on one server. Swarm
replicas and high availability don't apply to databases: two Postgres
containers on one volume would corrupt it. Postgres and Redis can have read
replicas on other servers instead, promoted by hand (see scale.md). Automatic
failover needs a tool such as Patroni or a managed service. Backups and
point-in-time recovery cover the "server died" case for a single database.

"Spread across nodes" is for stateless apps: give an app several replicas, or
turn on high availability, and Swarm places them on different nodes.

## Bring running containers under Dokploy

Containers and compose projects started by hand, on the Dokploy host or on a remote server, can be handed to Dokploy without losing their data. Open **Servers** and click the adopt icon on a server's row (or **Adopt containers** at the top, or search for it with Ctrl+J).

The page lists what Dokploy didn't start: compose projects with their containers, compose file and folder, and standalone containers with their image, ports, volumes, restart policy and how many env variables they have. Env values are never sent to the browser. Dokploy's own services, its infrastructure (`dokploy`, `dokploy-postgres`, `dokploy-redis`, `dokploy-traefik`, `dokploy-monitoring`), Swarm tasks and sandbox containers are left out.

Adopting takes two steps:

1. **Import** creates a Dokploy service in the project and environment you pick. Nothing is stopped or deployed. The dialog shows exactly what it creates first.
   - A compose project becomes a compose service with the project's own compose file and its `.env`. Dokploy runs it under a new project name, so each named volume the project already has (`<project>_<volume>`, or the name the file gives it) is written into the file as `external: true` with that name. The managed copy mounts the same data. Relative paths (bind mounts, `build`, `env_file`) are made absolute against the original folder, and `container_name` is dropped because the stopped original keeps that name. If the compose file is gone, one is rebuilt from the containers, with env values kept in the service's encrypted env instead of the file.
   - A standalone container becomes an application that runs the same image, with the env it set on top of the image, its published ports, the same named volumes and bind paths, its restart policy, and its command or entrypoint only where it overrode the image's. Ports bound to one address, such as `127.0.0.1`, are not published, since Dokploy ports listen on every interface.
2. **Switch over** stops the original containers (it does not remove them) and deploys the managed copy. Their ports are free by then, so the copy takes the same ones. Restart policies are set to `no` while they are stopped, so a Docker restart doesn't bring them back. If the deploy fails, the originals get their restart policy back and start again, and the page says so.

After a switch-over the old containers stay stopped. **Remove the old containers** runs `docker rm` on exactly those containers, after a confirmation. Volumes are never removed.

The same steps are in the API (`adopt.list`, `adopt.preview`, `adopt.import`, `adopt.switchOver`, `adopt.removeOriginals`) and as MCP tools (`list_unmanaged_containers`, `import_container`, `switch_over_import`). They need the permission to create services, and access to the server.

## Keep disks from filling up

Build servers fill their disks with build cache, old images and CI caches
until a deploy fails. Dokploy cleans them in three ways, and every run lands
in the same report.

- Nightly: the Docker cleanup you switch on per server, as before.
- On disk pressure: every 10 minutes Dokploy reads the disk where Docker
  keeps its data. Past the threshold (85% unless you change it) it cleans
  until the disk is back under the line. This is on by default for build
  servers and off for the rest. After a run it waits 30 minutes, or 6 hours
  if it couldn't get under the line, so it never loops.
- By hand: the eraser button on a server's row opens its cleanup, with a
  preview of what would go and a Clean now button.

A cleanup removes, in this order, and stops early once a pressure run is
under the line:

1. Build cache that no running build holds.
2. Dangling images, then unused images older than a day. An image any
   container uses, running or stopped, stays, as do images of stopped
   services.
3. CI containers that have finished, and CI networks nothing is attached to.
4. CI cache volumes, least recently used first, one at a time until the disk
   is under the line. Only while the disk is over the threshold, and never a
   cache a running job holds.
5. Deployment logs no kept deployment points at. Each service keeps its last
   ten deployments.
6. With system tidy on for the server: old Dokploy and Traefik images, the
   system journal and package caches. See [Upkeep](upkeep.md#system-tidy).

It never removes any other volume and never stops anything that runs.

When a pressure run can't get under the line, notification channels with
server threshold alerts get a "Disk almost full" message.

The cleanup window also lists volumes of deleted services: volumes Dokploy
made for a service that no longer exists, which no container uses. They can
hold the only copy of a database, so nothing removes them on its own. Each has
a Remove button that asks first.

Agents get three MCP tools: `get_cleanup_report`, `preview_cleanup` and
`run_cleanup`. The last one is destructive, so it waits for a person's
approval when the API key asks for that.

For log limits, disk forecasts, the weekly digest, restore drills of Dokploy
itself and right-sizing, see [Upkeep and recovery](upkeep.md).
