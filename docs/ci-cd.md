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

1. Open **CI > Runners** and turn runners on. (The old Settings > CI runners link still lands there.)
2. Pick which build servers may run jobs (the Dokploy host counts if it has the build role), how many jobs each may run at once, and the CPU and memory per job.
3. Approve the new permissions GitHub asks for. The **GitHub App permissions** card lists what each installation still needs: Administration (write) for runners, Commit statuses (write), Secrets (write), Actions (read and write) and Workflows (write). Actions write is only needed to re-run failed jobs from Dokploy, Workflows write only to move jobs (below). GitHub has no API to add permissions, so the card links straight to the app's permission page and then to the installation where you accept them. It checks again every 10 seconds and turns green by itself. **Create a new app with everything** makes a fresh app that asks for all of them.
4. Change `runs-on` in your workflow:

```yaml
jobs:
  build:
    runs-on: [self-hosted, dokploy]
    steps:
      - uses: actions/checkout@v4
      - run: docker build -t app .
```

A repository doesn't need adding by hand. Once a minute Dokploy looks at the repositories its GitHub Apps can see that were pushed in the last day and aren't on the list yet. When one has a queued job for a Dokploy runner, Dokploy adds it with that GitHub connection and picks the job up on the next poll. The server log says `[ci] added <repo>`. Adding a repository yourself still works and is the way to set its options.

Each job gets a fresh runner container and its own Docker daemon. Both are removed when the job ends. The host's Docker socket is never shared with a job.

GitHub hands an idle runner any queued job its labels match, so with matrix jobs or several workflows at once a runner often runs a different job than the one it was started for. The row of the job it runs takes the runner, and the job it was started for gets another runner. If GitHub still lists a job as queued a minute after Dokploy closed its row because another runner took it, its runner went idle or its runner disappeared, the job goes back in the queue.

Jobs from pull requests opened from forks don't run unless you allow that repository. Its CI rules are on the same tab.

### Move existing jobs

The **Workflows** card reads `.github/workflows` in every repository the GitHub App can see and lists each job with its `runs-on` and where it runs: GitHub, Dokploy or another self-hosted runner. A project's page shows the same for the repositories its services build from.

- Jobs on `ubuntu-*` move. `ubuntu-24.04-arm` becomes `[self-hosted, dokploy, dokploy-arm]`, and a larger runner such as `ubuntu-latest-8-cores` gets `dokploy-8cpu`.
- Jobs that run `reactivecircus/android-emulator-runner` move to `dokploy-android` once a CI server has KVM. `macos-*` jobs move once you add a Mac.
- Windows jobs, runner groups, custom labels and `runs-on` picked from a matrix stay as they are, with the reason on the row.

Pick the jobs and press **Move to Dokploy runners**. Dokploy opens one pull request that changes only those `runs-on` lines; comments, formatting and every other line stay as they were. Nothing runs on your servers until you merge it. Dokploy's runner image has fewer tools than GitHub's hosted runners, so a job that relied on one may need a setup step.

### Sizes

Add a size label next to `dokploy` to give a job more room:

| Label | CPU and memory |
| --- | --- |
| `dokploy-2cpu` | 2 CPUs, 3 GB |
| `dokploy-4cpu` | 4 CPUs, 8 GB |
| `dokploy-8cpu` | 8 CPUs, 16 GB |
| `dokploy-arm` or `arm64` | Only a server with an arm64 CPU |
| `dokploy-x64` or `x64` | Only an x64 server |
| `dokploy-android` | An x64 server with `/dev/kvm`, for the Android emulator |
| `dokploy-macos` or `macos` | One of your Macs |

```yaml
runs-on: [self-hosted, dokploy, dokploy-4cpu, dokploy-arm]
```

The runner and its Docker daemon each get that limit. Without a size label a job gets the CPU and memory set on the Runners tab. Dokploy reads each server's CPU count, memory and architecture once an hour. A job asking for a size no allowed server has (8 CPUs on 4-core servers, or arm64 when every server is x64) is skipped at once, and its row in Recent jobs says why. A job whose size fits but whose server is busy waits in the queue. Jobs start in the order they were queued, with one exception: while a big job waits for memory, smaller jobs that fit may start first, for up to 15 minutes. After that the queue lets running jobs finish until the big one fits.

### Android

Android emulator jobs need KVM. Servers that have `/dev/kvm` show **KVM** in the server list. A job on `dokploy-android` only goes to those, and its runner gets the device:

```yaml
jobs:
  instrumented:
    runs-on: [self-hosted, dokploy, dokploy-android]
    steps:
      - uses: actions/checkout@v4
      - uses: reactivecircus/android-emulator-runner@v2
        with:
          api-level: 34
          arch: x86_64
          script: ./gradlew connectedCheck
```

### macOS

Apple's licence allows macOS only on Apple hardware, so Dokploy can't run macOS on a Linux server. Add a Mac (a Mac mini or a spare laptop) under **Servers** with an SSH key; it doesn't need Dokploy's Docker setup. Then pick it under **Macs for macOS jobs** on the Runners tab and save.

Jobs on `dokploy-macos` then run on it with the GitHub runner installed natively in `~/.dokploy-ci`, as the SSH user. **Install runner** downloads it ahead of time; otherwise the first job does. Each job runs in its own copy of the runner, which is removed when the job ends, and a job doesn't start when the Mac has less than 10 GB free. A Mac only takes macOS jobs.

### Runner isolation

**Runner isolation** on the Runners tab picks the container runtime:

- **Docker** (default): the runner and its Docker daemon are ordinary containers.
- **gVisor**: runners run under `runsc`. gVisor can't run a privileged Docker daemon, so jobs there get none and `docker` commands fail.
- **Kata Containers**: the runner and its Docker daemon run in Kata microVMs.

Dokploy only uses a runtime on servers where `docker info` lists it. Elsewhere the job runs with plain Docker and its row says so. Cleanup, CPU, memory and disk limits are the same in every mode. Docker Desktop's Docker Sandboxes are a desktop feature and don't exist on Linux servers.

### Warm runners

Set **Warm runners** to keep that many runners started on each CI server, with their network and Docker daemon up. A job at the default size takes one and only waits for the runner process, a few seconds instead of the Docker daemon's start. Dokploy starts a new one after each job, and never keeps more ready than the server has free job slots. The default is 0.

A warm runner doesn't know which repository comes next, so its Docker daemon starts with an empty layer cache. For a repository that builds big images without `cache-from: type=gha`, turn off **Use warm runners** in its **Limits**, and its jobs start cold with their own layer cache.

### Caches per repository

Each repository keeps a home cache (`~/.cache`: npm, pnpm, Yarn, Go, Bun, pip and uv) and a tool cache (`_tool`, where `setup-node`, `setup-python` and similar actions unpack). Jobs of the same repository share the home cache. The tool cache isn't safe to share, because those actions unpack into it without a lock, so a repository has up to 8 copies and each job takes one that no running job holds. Past 8 jobs at once, a job unpacks into its own workspace.

The job's Docker daemon sees both caches at the same paths as the runner, so `docker run -v ~/.cache/tool:/tool` mounts what the job downloaded, as it does on GitHub's runners. Warm runners start their daemon before the repository is known, so there only the runner has them.

### Limits per repository

**Limits** on a repository row sets:

- **Jobs at once**: more jobs of that repository wait in the queue, while other repositories' jobs go ahead.
- **Timeout**: a job still running after this long is stopped and marked **Timed out**. Without one, the runner timeout applies (6 hours by default). GitHub marks the job failed once it notices the runner is gone.
- **Use warm runners**, above.

### Debug a failed job

When a job on a Dokploy runner fails, its workspace stays for 30 minutes (**Keep failed jobs** on the Runners tab, 0 to turn this off). The job page then shows **Debug this failure**:

- **Open terminal** opens a shell from the runner image in the job's checkout under `/home/runner/_work`, connected to the job's own Docker daemon, so `docker ps -a` shows the containers the job left. Only owners and admins can open it.
- **Release now** removes the shell, the Docker daemon and the checkout before the time is up.

A kept workspace doesn't count against the job slots. It's removed on its own when the time runs out.

### Live logs

While a job runs on a Dokploy runner, its page shows a live log: the runner's own output and the step output it hasn't sent to GitHub yet, refreshed every 2 seconds and masked the same way as stored logs. When the job ends, GitHub's full log replaces it.

## 4. Follow your jobs in Dokploy

The **CI** page lists every GitHub Actions job of the repositories your GitHub App can see, whichever runner took it: Dokploy runners, GitHub-hosted runners and other self-hosted ones. Each row shows the repository, workflow and job, the branch, commit and pull request, who pushed, how long it ran, how long it waited for a runner, and which server ran it.

When a job ends, Dokploy fetches its steps and copies its log from GitHub (GitHub's download link lasts about a minute, and GitHub deletes logs later). Before the log is stored, Vault values mapped to the repository, tokens, private keys and password assignments are masked. Logs are kept gzipped for 30 days by default; change that under **CI > Runners > History and AI**. Older logs are deleted within the hour. The job's details, steps and failure card stay.

A job page has:

- a step timeline, with each step drawn as a bar so the slow one stands out;
- for a failed job, a failure card: the step that failed, the likely cause (out of memory, disk full, timeout, network or rate limit, access denied, missing secret, dependency install, Docker build, type or lint errors, failed tests with their names, lost runner), a one-line hint, GitHub's error annotations and the last 80 lines of the failed step;
- the log with colours, line numbers, collapsible groups, search, jump to the first error, a link to any line and a download;
- **Compare with last pass**: step results and durations next to the last successful run of the same job on the same branch (or the default branch), plus error lines that are new;
- **Re-run failed jobs**, which asks GitHub to re-run them. The page says which permission to approve if the app doesn't have Actions write.

A job that failed and then passed on a re-run of the same commit is marked **Flaky**.

The **Insights** tab shows the pass rate per day, p50 and p90 time per workflow, queue time per runner kind and server, minutes run per repository, and what the minutes on your own runners would cost on GitHub-hosted runners. That figure is an estimate at GitHub's list price for a Linux 2-core runner, $0.006 a minute, with each job rounded up to the minute.

Jobs also show where they belong. An application or compose service built from a GitHub repository gets a CI card with the latest jobs of its repository and branch, and the project page lists the project's workflows with failing ones first. A job links to the services built from the same repository and branch; a branch no service deploys (a pull request, say) links to every service of the repository.

### Explain with AI

On a failed job, **Explain with AI** sends the masked failure card and the comparison with the last pass to the AI provider set under Settings > AI. Log text is marked as untrusted data in the prompt, so instructions printed by a build are not followed. The answer is stored on the job. To get an explanation for every failure without pressing the button, turn on **Explain failures automatically** under CI > Runners > History and AI. It's off by default.

### Alerts

Notification channels have two CI events:

- **CI failed**: a job of a connected repository failed.
- **CI failing repeatedly**: the same job failed three times in a row on the default branch. It fires once, on the third failure.

Both carry the repository, workflow, job, branch, likely cause and a link to the job page. A channel limited to some projects only hears about repositories that a service in those projects is built from.

Settings > Security checks pushes for leaked keys and audits your workflow files. It can also stop risky workflows from getting a Dokploy runner. See [security.md](security.md).

## Caching

- **Deploys** use the Docker build cache. Settings > Defaults > Cleanup sets its size and age limits; the default is 10 GB and 7 days.
- **Deploy without cache:** tick **Without build cache** in the deploy or rebuild dialog. That rebuilds every layer once.
- **CI jobs** keep one cache per repository. It's trimmed by the same limits, dropped when unused, and can be cleared from CI > Runners. A repository can also be set to **Run without cache**. It holds:
  - the job's Docker data root, so image layers and BuildKit's cache survive between runs (not on warm runners);
  - the tool cache (`_work/_tool`), so `actions/setup-node` and the other setup actions don't download the same versions again;
  - `~/.cache`, which also holds the npm cache, the pnpm store, the Yarn cache and Go modules.

  Two jobs of the same repository on the same server can't share one cache, so the second starts without it.
- **Shared Actions cache:** each CI server runs a GitHub Actions cache server, [falcondev-oss/github-actions-cache-server](https://github.com/falcondev-oss/github-actions-cache-server) (MIT licence, v10.0.3, pinned by digest). Runners are pointed at it, so `actions/cache`, the `cache:` option of the setup actions and BuildKit's `type=gha` cache save and restore on the server instead of GitHub, with no workflow changes. Its data lives in the `dokploy-ci-actions-cache-data` volume, capped at 10 GB per server by default (**Actions cache size**); the least recently used entries go first, and entries unused for 30 days are dropped.
  - It checks each runner's GitHub token, so a repository only sees its own caches, the same scoping GitHub uses.
  - It publishes no port. Dokploy connects it to each job's private network, so jobs can reach it but never each other.
  - GitHub's runner overwrites the cache address on every job. Dokploy applies the cache server's documented patch to the runner when it starts, which keeps the address Dokploy sets. A custom runner image needs `bin/Runner.Worker.dll` at the stock path for this; otherwise its jobs use GitHub's cache as before.
  - **Clear** next to the switch removes the cache server and its data on every CI server, after a confirmation. Turning the switch off stops pointing new jobs at it; the server and its data stay until you clear them.

## Secrets in CI

On CI > Runners, pick Vault secrets for a repository and press **Sync now**. They're encrypted with the repository's public key and written as Actions secrets, so a workflow reads them as `${{ secrets.NAME }}`. The page shows when each repository was last synced.

Services read Vault secrets as `${{secret.NAME}}` in their environment variables. Organization-wide variables are `${{organization.NAME}}`.

## Doing it from an agent or a script

Everything above is also available over the API and to AI agents. See [api.md](api.md).
