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

Add the machine as a server, then under Settings > Defaults set "New databases
go to" to it. The create-database dialog picks that server for you, and API
calls that don't name a `serverId` use it too, except libSQL, whose API
requires one. Passing `serverId: null` still means the Dokploy server.

Dokploy runs each database as a single container on one server. It doesn't
replicate a database across servers, and replicas or high availability don't
apply to databases: two Postgres containers on one volume would corrupt it.
For a highly available Postgres you'd run a replicated setup yourself, such as
Patroni or a managed service, and point your apps at it. Backups and
point-in-time recovery cover the "server died" case for a single database.

"Spread across nodes" is for stateless apps: give an app several replicas, or
turn on high availability, and Swarm places them on different nodes.
