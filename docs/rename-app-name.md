# Rename app name

The app name is what the server calls a service: the Swarm service of an application or database, the compose project of a stack, the prefix of their volumes, and the host name other services use to reach it. Dokploy suggests one with a random suffix when a service is created, and until now it could only change before the first deploy.

The **Rename app name** button (top right of a service, next to Transfer) changes it on a running service. It needs the rights to create and delete the service. API keys and agents can use it (`rename.plan`, `rename.run`, MCP tools `plan_rename_app` and `rename_app`).

## What happens

Press **Check** first. The plan lists every step, the volumes it copies with their sizes, other services whose env names the old host, and the expected downtime. Nothing changes until you press **Rename**.

| Service     | Steps                                                                                                                                  | Downtime                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Application | Tag the image under the new name, start the new Swarm service, write the Traefik file for its domains, remove the old service and file | None, unless it has volumes or published ports |
| Compose     | `docker compose down` (volumes stay), copy the project volumes, move the code folder, deploy under the new project name                | Copy plus start                                |
| Database    | Stop the Swarm service, copy the data volume (and a Postgres WAL archive), remove the old service, deploy under the new name           | Copy plus start                                |

An application whose image lives in a registry, or that is built on a build server, is built again under the new name.

Volumes are copied, never moved. Each copy is checked (number of files and total bytes) before Dokploy switches the name. The old volumes stay on the server; delete them once the service runs well. A volume you named yourself keeps its name. Mounts and volume backups that pointed at a renamed volume follow it.

If something fails before the switch, the folder moves back and the old service starts again. After the switch the service is called by its new name; a failed start is retried with **Deploy**.

## Who still uses the old name

- **Other services' env.** Keys in applications and compose stacks of the organization that name the old host (`DATABASE_URL=postgres://…@<old>:5432/…`) are rewritten and those services redeployed, unless you untick it.
- **Network alias.** Applications and databases keep answering to the old name as an alias on their networks, so anything not updated keeps working. It is stored under **Advanced › Swarm settings › Network**; remove it there once nothing uses the old name. While it is set, network changes made elsewhere in the settings don't apply.
- **Not changed, only listed:** vault secrets, shared project and environment env, and code or config outside Dokploy. Compose containers have no alias: other services reach them as `<old>-<service>-1` until they are pointed at the new name.

## Refused

- A deployment of the service is running.
- The new name is used by another service, or the server already has a Swarm service, compose project, folder or volume under it.
- An application uses blue-green or canary deploys (switch to rolling first).
- A database has replicas.

Deployment logs, metrics and audit entries from before the rename stay under the old name.
