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
| `githubHub.*` | List repositories across connected organizations, detect how to run one, deploy it |
| `ci.*` | Runner settings, per-repository rules, jobs, cache clearing, Vault secret sync |
| `application.deploy`, `compose.deploy` | Deploy, with `noCache` to skip the build cache |
| `deployment.*` | Deployment history and the queue, including why a job waits |
| `platformDefaults.hostRoles` | What the Dokploy host does: builds, services or both |
| `vault.*` | Secrets, providers, usage and organization variables |

## For AI agents (MCP)

Point an MCP client at `https://<your-panel>/api/mcp` with an API key. The tools cover services, deployments, logs, the Vault, backups and servers, plus these CI/CD tools:

| Tool | Does |
| --- | --- |
| `list_repositories` | Repositories across every connected account, and what's deployed from each |
| `deploy_repository` | Create a service from a repository (`owner`, `repo`) and deploy it |
| `deploy_application` | Deploy, optionally without the build cache |
| `ci_status` | Runner settings, repository rules and recent jobs |
| `configure_ci` | Turn runners on or off, pick servers, set limits and caching |
| `set_ci_repository` | Allow fork pull requests, or run a repository without cache |
| `sync_ci_secrets` | Push mapped Vault secrets into a repository's Actions secrets |
| `clear_ci_cache` | Drop a repository's CI cache (needs approval in the assistant) |

Secret values never reach an agent: responses are masked, and tools that would reveal a value aren't offered. In the built-in assistant, Settings > Agents sets who may use it, which tools, daily caps and which steps need approval.
