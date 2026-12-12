# API and agents

Everything the dashboard does goes through one API, so scripts and AI agents can do the same things, with the same permissions.

## Where to find the endpoints

- **Swagger UI:** `https://<your-panel>/swagger` lists every endpoint, grouped by area, and lets you try them.
- **OpenAPI document:** `GET https://<your-panel>/api/settings.getOpenApiDocument`, for code generators and API clients.
- **Base URL for calls:** `https://<your-panel>/api/<area>.<action>`, for example `/api/application.deploy`. Reads are `GET` with the input as query parameters; changes are `POST` with a JSON body.

## Authentication

Create an API key under **Profile > API keys** and send it as the `x-api-key` header. A key acts as the person who made it. A service account key (Settings > Agents) has only the scopes you grant it.

```sh
curl -X POST https://<your-panel>/api/application.deploy \
  -H "x-api-key: $DOKPLOY_KEY" -H "content-type: application/json" \
  -d '{"applicationId": "<id>"}'
```

## CI/CD endpoints

| Area | What it covers |
| --- | --- |
| `githubHub.*` | List repositories across connected organizations, detect how to run one (with its `.env` example keys and Dockerfile port), and create it with env, domain and an optional first deploy |
| `ci.*` | Runner settings, per-repository rules, jobs, cache clearing, Vault secret sync |
| `application.deploy`, `compose.deploy` | Deploy, with `noCache` to skip the build cache |
| `deployment.*` | Deployment history and the queue, including why a job waits |
| `platformDefaults.hostRoles` | What the Dokploy host does: builds, services or both |
| `vault.*` | Secrets, providers, usage and organization variables |
| `adopt.list`, `adopt.preview`, `adopt.import`, `adopt.switchOver`, `adopt.removeOriginals` | Containers and compose projects Dokploy didn't start, and bringing them under Dokploy (see [servers.md](servers.md)) |

## For AI agents (MCP)

Point an MCP client at `https://<your-panel>/api/mcp` with an API key. Every tool calls the same API as the dashboard with the key's own permissions.

| Tool | Does |
| --- | --- |
| `list_projects` | Projects and their environments |
| `list_services` | Services in one environment, with status |
| `get_application` | One application's settings, source, domains and status |
| `list_deployments` | Recent deployments of an application or stack (`id`, `type`, `limit`) |
| `get_deployment_log` | The last lines of one deployment's build log (`deploymentId`, `tail`) |
| `wait_for_deployment` | Wait, up to 600 s, for a deployment to finish; returns its status and error |
| `read_service_logs` | Recent container logs of an application or stack (`id`, `type`, `tail`) |
| `deploy_application` | Deploy, optionally without the build cache; returns the new `deploymentId` |
| `deploy_compose` | Deploy a stack, optionally without the build cache; returns the new `deploymentId` |
| `rollback` | Roll back to an earlier deployment (`rollbackId`; needs approval in the assistant) |
| `add_domain` | Route a host to an application or a compose service, with HTTPS by default |
| `set_environment_variables` | Replace an application's variables (needs approval in the assistant) |
| `list_secrets`, `create_secret` | Vault secret names, and a new write-only secret |
| `fleet_overview`, `list_servers`, `list_fleet` | Servers, their health and version drift |
| `host_capabilities`, `list_containers`, `prune_preview` | What a host can do, its containers, and what a cleanup would free |
| `run_on_servers` | Run a shell command on servers (needs approval) |
| `plan_firewall`, `apply_firewall` | Preview and apply the firewall |
| `mesh_status` | The secure network and which servers are on it |
| `backup_health`, `run_backup`, `run_restore_drill` | Backup state, a backup now, a restore drill |
| `recovery_window`, `recover_to_point_in_time` | Postgres point-in-time recovery |
| `list_playbooks`, `run_playbook` | Ansible runs |
| `list_unmanaged_containers`, `import_container`, `switch_over_import` | Find containers started outside Dokploy, import one, and switch over to the managed copy (needs approval in the assistant) |
| `list_jobs`, `get_job`, `get_job_log`, `wait_for_approval` | Follow background jobs and approvals |
| `list_repositories` | Repositories across every connected account, and what's deployed from each |
| `deploy_repository` | Create a service from a repository (`owner`, `repo`) and deploy it |
| `ci_status` | Runner settings, repository rules and recent jobs |
| `configure_ci` | Turn runners on or off, pick servers, set limits and caching |
| `set_ci_repository` | Allow fork pull requests, or run a repository without cache |
| `sync_ci_secrets` | Push mapped Vault secrets into a repository's Actions secrets |
| `clear_ci_cache` | Drop a repository's CI cache (needs approval in the assistant) |

A debugging loop for an agent: `deploy_application`, then `wait_for_deployment`, then `get_deployment_log` if it failed or `read_service_logs` if it runs but misbehaves.

Backups, drills, fleet commands, firewall applies and playbooks run as background jobs. While those are off, the tools that queue them fail with "Background jobs are off" instead of waiting forever.

Secret values never reach an agent: responses are masked, and tools that would reveal a value aren't offered. In the built-in assistant, Settings > Agents sets who may use it, which tools, daily caps and which steps need approval.
