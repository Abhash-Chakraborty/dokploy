# Scaling databases and apps

## Database pool

Open Servers > Database pool (or search for it with Ctrl+J). Every remote
server that can run services is listed with its free disk, free memory, the
databases on it and, for Postgres, its open connections. Measure now reads
them over SSH; Dokploy keeps the reading for 30 minutes.

Turn on Database server for the servers that should take new databases. When
the create-database dialog, an API call or an MCP tool leaves the server out,
the database goes to the pool member with the most room. Free disk counts
most, free memory next, and every database already on a server counts against
it a little, so equal servers fill up in turns. A server with under 2 GB of
free disk is skipped. The dialog preselects that server and says why. Picking
another server, or `serverId: null` for the Dokploy server, still wins. With an
empty pool, Settings > Defaults decides as before.

Joining the pool moves nothing that already runs.

## Moving a database

Each database page has a Scale tab. Pick a server to see how the move would go
before anything happens.

Postgres moves while it keeps running:

1. Dokploy starts an empty copy on the new server with the same image, user
   and password.
2. It copies roles and every database with `pg_dump` and `pg_restore` while the
   old one keeps serving.
3. It sets `default_transaction_read_only` on the old databases and closes
   their connections, so nothing new is written.
4. It copies everything again, switches Dokploy to the new server and stops
   the old service.
5. It removes the old service. The old volume stays on the old server.

The page shows each step with its time and the measured downtime, counted from
the freeze to the switch. The freeze lasts as long as one full dump and
restore, so it is seconds for small databases and minutes for large ones. If
anything fails before the switch, the old database is made writable again and
the new copy is removed.

Postgres falls back to the stop-and-copy move when both servers are in one
Swarm (two services can't share a name) or when it has file or bind mounts.
MySQL, MariaDB, Mongo and Redis always use stop-and-copy: the database stops,
its volumes are copied and it starts on the new server.

Logical replication would shorten the freeze to the last few changes. It needs
`wal_level=logical`, which the official image doesn't set and which takes a
restart to change, so this release doesn't use it.

## Apps follow

The Scale tab lists every app and compose stack whose env names the database's
internal host (its app name). For each one it shows the address it would use:

- On the database's new server, the app name keeps working, so it only needs a
  redeploy.
- On another server, it gets the new server's address and the database's
  external port. Without an external port it can't reach the database, and the
  tab says so.

Tick the services and press Update and redeploy. Dokploy rewrites only the
host and port in the keys it found and redeploys them one at a time.

## Read replicas

Postgres and Redis databases can have read replicas on any server. A replica
on another server connects through the primary's external port.

- Postgres: Dokploy adds a `host replication all all` line to the primary's
  `pg_hba.conf` (with the same auth method as its other lines) and reloads it.
  The replica copies the primary with `pg_basebackup -R` and streams from it.
  Lag is the time since the last replayed change, or zero when it has replayed
  everything it received.
- Redis: the replica runs `redis-server --replicaof` with the primary's
  password. Lag is the seconds since it last heard from the primary.

Promote makes a replica accept writes and stops it following the primary for
good. It is never automatic. The original keeps running, and apps keep using it
until you point them at the replica. Removing a replica removes its service and
keeps its volume.

## Apps that scale on load

An app's Scale tab turns on autoscaling with a minimum and maximum replica
count, a CPU target (percent of one core per replica, as `docker stats` shows
it), a memory target (percent of the limit) and a cool-down.

Every minute a background job averages CPU and memory over the app's running
replicas. When either is over its target it adds replicas in proportion
(at least one, up to the maximum). It removes one only when every target is
under 60% of its value, so load near the target doesn't flap. After any change
it waits for the cool-down. Scaling uses the same Swarm service update as a
deploy, so tasks roll per the app's update config, and the stored replica count
follows so the next deploy keeps it. Scale now sets a count by hand.

Autoscaling needs background jobs (Settings > Jobs). Load is read on the app's
own server, so replicas Swarm placed on other nodes aren't counted yet. Apps in
global mode have no replica count and are skipped.

## Apps on several servers

Replicas spread over servers only when those servers are nodes of one Swarm
(Settings > Cluster). Swarm then places them by the app's placement rules
(high availability adds a spread preference) and its routing mesh shares
requests over all of them, so one domain covers every node. A health check
takes a hung replica out of rotation. The Across servers panel shows which of
these the app has.

Edge forwarding (v0.35) lets the main Traefik serve a remote server's domains
over the mesh. It forwards to one server; it doesn't balance one domain across
separate servers.

## Limits

- One database lives on one server. Dokploy doesn't shard. A database too big
  for one server needs sharding or a tool such as Citus.
- No automatic failover: a replica takes over only when someone promotes it.
  Tools like Patroni come after replicas.
- Moving Postgres copies whole databases twice; the freeze grows with size.

The same actions are in the API (`scale.*`) and as MCP tools: `database_pool`,
`set_database_pool`, `plan_database_move`, `move_database`,
`get_database_move`, `database_followers`, `update_database_followers`,
`list_database_replicas`, `create_database_replica`,
`promote_database_replica`, `get_autoscale`, `set_autoscale` and `scale_app`.
