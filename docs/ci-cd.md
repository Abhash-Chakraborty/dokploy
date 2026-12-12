# CI/CD

Push to a branch and it deploys. Add one line to a workflow and its jobs run on your own servers instead of GitHub's paid runners.

## 1. Connect GitHub

Open **Repositories** in the sidebar and choose **Connect an organization**. Type the organization's name as it appears in `github.com/<name>`. GitHub then creates the app under the organization, so you need to be an owner there. **Personal account** does the same for your own account.

GitHub asks which repositories the app may read. Pick some or all; every one of them then shows up on the Repositories page. To add a second organization, use **Install on another organization** on the same page.

GitLab, Bitbucket and Gitea connect from the tiles on the same page. Their repositories deploy from a service's **Source** tab.

## 2. Deploy a repository

On **Repositories**, press **Deploy** next to a repository. The sheet reads the branch and decides how to run it:

| Found in the repository | Runs as |
| --- | --- |
| `Dockerfile` | An app built from that Dockerfile |
| `compose.yaml` or `docker-compose.yml` | A Compose stack |
| Neither | An app built by Railpack, which detects the stack |

The sheet also names the framework it found in `package.json`, `requirements.txt`, `pyproject.toml`, `go.mod`, `Gemfile` or `composer.json`, for example "Next.js · built with Railpack". That's for your information; Railpack builds all of them.

You can change that, the branch, the project and the server. **Deploy** creates the project and the service, turns on push-to-deploy and starts the first build. From then on, every push to that branch deploys again, and GitHub shows the result as a commit status.

If you add a domain whose zone is in **Settings > DNS**, the sheet creates its DNS record too.

### Ports

Apps built by Railpack, Nixpacks or a buildpack get a `PORT` variable at runtime: the container port of the app's first domain, or 3000 when it has none. Most frameworks listen on `PORT`, so the domain works without looking up which port the framework picks by default. Add your own `PORT` on the **Environment** tab to override it. Apps built from a Dockerfile or a Docker image don't get one, since their authors pick the port. Static builds serve with nginx on port 80, so their domains default to 80.

### Deploy links

The link icon on a repository's row (**Copy deploy link**) copies a link that opens the deploy sheet for it:

```
https://dokploy.example.com/dashboard/repositories?deploy=owner/repo
```

Add `&branch=<name>` to start from another branch. The link works for anyone signed in to your Dokploy whose GitHub connection can see the repository; for everyone else the page says that no connected installation can see it.

To put it in a README as a badge:

```markdown
[![Deploy on Dokploy](https://img.shields.io/badge/deploy-Dokploy-blue)](https://dokploy.example.com/dashboard/repositories?deploy=owner/repo)
```

Builds run on the least busy build server (Settings > Builds). A build waits in the queue while that server's disk or memory is at 95% or more, and the queue shows why it's waiting.

## 3. Run GitHub Actions on your servers

1. Open **Settings > CI runners** and turn runners on.
2. Pick which build servers may run jobs (the Dokploy host counts if it has the build role), how many jobs each may run at once, and the CPU and memory per job.
3. Approve the new permissions GitHub asks for. The page lists what each installation still needs: Administration (write) for runners, Commit statuses (write), Secrets (write) and Actions (read).
4. Change `runs-on` in your workflow:

```yaml
jobs:
  build:
    runs-on: [self-hosted, dokploy]
    steps:
      - uses: actions/checkout@v4
      - run: docker build -t app .
```

Each job gets a fresh runner container and its own Docker daemon. Both are removed when the job ends. The host's Docker socket is never shared with a job.

Jobs from pull requests opened from forks don't run unless you allow that repository. Its CI rules are on the same page.

Settings > Security checks pushes for leaked keys and audits your workflow files. It can also stop risky workflows from getting a Dokploy runner. See [security.md](security.md).

## Caching

- **Deploys** use the Docker build cache. Settings > Defaults > Cleanup sets its size and age limits; the default is 10 GB and 7 days.
- **Deploy without cache:** tick **Without build cache** in the deploy or rebuild dialog. That rebuilds every layer once.
- **CI jobs** keep one cache per repository. It's trimmed by the same limits, dropped when unused, and can be cleared from Settings > CI runners. A repository can also be set to **Run without cache**.

## Secrets in CI

On Settings > CI runners, pick Vault secrets for a repository and press **Sync now**. They're encrypted with the repository's public key and written as Actions secrets, so a workflow reads them as `${{ secrets.NAME }}`. The page shows when each repository was last synced.

Services read Vault secrets as `${{secret.NAME}}` in their environment variables. Organization-wide variables are `${{organization.NAME}}`.

## Doing it from an agent or a script

Everything above is also available over the API and to AI agents. See [api.md](api.md).
