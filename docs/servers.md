# Servers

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
