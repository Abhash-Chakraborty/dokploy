# Upkeep and recovery

Servers bloat slowly: container logs with no cap, a journal nobody trims, old
Dokploy images after each update. Backups that were never restored fail when
you need them. These pages watch for both.

## Container log limits

Docker keeps every line a container prints unless something caps it. Dokploy
now caps it in two places:

- New servers: setup adds `log-driver: json-file` with `max-size 50m` and
  `max-file 3` to `/etc/docker/daemon.json`, only when the file says nothing
  about logging. Other keys stay as they were. On a fresh install setup
  restarts Docker anyway, so the limits apply at once. On a server that
  already ran Docker, setup does not restart it; the limits apply after the
  next Docker restart.
- Running services: an application or database without its own log driver
  gets json-file with the same limits on its next deploy. A log driver set on
  the service (Advanced > Logging) always wins. Compose services rely on the
  daemon setting.

Change the size and number of files in Settings > Defaults, under Cleanup. A
size of 0 turns the service default off.

The Servers page has a Logs column: how much container logs take on each
server, and how many services still write logs without a cap.

## System tidy

Off by default, per server, in the server's cleanup window. When on, every
cleanup on that server (nightly, on disk pressure and Clean now) also:

- removes old Dokploy (`dokploy/dokploy`, `ghcr.io/*/dokploy`) and Traefik
  images. The running version stays, and so does the newest older one for a
  rollback. A newer image that nothing runs yet stays too, and an image any
  container uses is never removed;
- trims the system journal to a size you pick (500 MB unless you change it);
- clears apt, apk or dnf download caches.

The preview in the cleanup window shows what each step would free. On the
Dokploy host these steps run in a short-lived container with access to the
host's root, since the Dokploy container can't see the journal.

## Upkeep report

Servers > Upkeep (or search for it). Every 6 hours Dokploy records each
server's disk use and what takes it: volumes, images, build cache, container
logs and the journal. Every 30 minutes it records each service's memory use.
The page shows, per server:

- the disk trend over 14 days and "full in about N days" from a straight-line
  fit. It is hidden while the disk isn't growing steadily;
- what grew most this week;
- certificates expiring within 14 days, from Traefik's `acme.json` and
  uploaded certificates;
- services scaled to zero for 30 days or more;
- volumes left behind by deleted services;
- services without log limits.

And across the organization: databases with no successful backup in 48 hours
(or none set up), restore drills that failed last time, a newer Dokploy
release, and right-sizing suggestions.

Every Monday at 08:00 the same report goes out as one digest to the
notification channels that have server threshold alerts on.

## Right-sizing

After a week of readings, a service gets a suggested memory size when its peak
use (p95) stays under 30% of what it reserves or is capped at, or when it has
no memory limit at all. The suggestion is p95 × 1.5, rounded up to 64 MB (256
MB above 1 GB). Apply sets the reservation to that and the limit to twice it.
Nothing changes until the next deploy. The suggestion shows on the Upkeep page
and in the service's Advanced > Resources section.

## Recovery

Servers > Recovery lists what is backed up (Dokploy itself, each database
dump, volumes, restic policies), where each goes and when it last worked, and
which databases have no backup at all. It also has the steps to bring
everything back on a new server and a link to the Vault recovery kit.

The recovery drill downloads the latest backup of Dokploy itself, restores
the database into a throwaway Postgres container on the Dokploy host (no
network, its own password, labelled `com.abhash.recovery-drill`), checks that
the tables came back and that `organization`, `user` and `member` have rows,
then removes the container. The live database is never read or written. It
runs every Sunday at 04:30 and from Run drill on the page. A failed drill is
sent to channels with Dokploy backup alerts on.

## API and MCP

The `upkeep.*` API has the same data. Agents get `get_upkeep_report`,
`run_recovery_drill`, `get_recovery_status`, `list_rightsizing` and
`apply_rightsizing`. The last one changes a service's resources, so it is
marked destructive.
