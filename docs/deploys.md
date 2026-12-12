# Deploy queue, promotion and deploy guards

## Newest push wins

Deploys wait in a queue per server. Different services build side by side,
up to the server's "builds at once" setting; two deploys of the same service
never run together.

When a deploy of an application or compose is queued while an older deploy of
the same service is still waiting, the older one is dropped. Its row in the
deployments list reads "Replaced by a newer deploy" with the status
Cancelled, not Error. Only waiting deploys are replaced, and only for the same
service. Preview deployments are left alone, since each one is its own pull
request.

Deployments > Also stop a build in progress goes one step further: when a
newer deploy arrives, the build running now is interrupted and the newer one
starts next. Only the build steps of that one deploy are stopped (the processes
writing its log), so other services building on the same server keep going.
The running containers keep serving until the new deploy replaces them. The
stopped deploy reads "Stopped for a newer deploy".

While a deploy waits, the service header and the deployments tab show
"Queued · position N" and a rough start time. The estimate assumes every build
ahead takes as long as this service's last five successful builds, with the
server's "builds at once" slots in parallel. Without history there is no
estimate.

## Build once, promote

Promote to… on an application's General tab sends the exact image the
application runs now to another application, usually the same app in another
environment (staging to production). Nothing is built. The target keeps its
own variables, domains, mounts, replicas and deploy settings; only the image
changes. Same repository and same name rank first in the picker.

The image is taken from the running Swarm service, which Swarm pins by digest,
so the target gets byte-for-byte what was tested. The deployment is titled
"Promoted from staging/api @ sha256:…" and its description holds the full
image reference.

Promotion is refused, with the reason, when:

- the source isn't running, so there is no image;
- the image only exists in one server's local Docker (no registry, and no
  default registry used for this app), because other servers can't pull it;
- the running image has no digest, which happens when it was never pushed to a
  registry. Set a registry, deploy once, then promote.

A later normal deploy of the target builds from its own source again.

## Deploy guards

An environment's Deploy guards (in the environment header) hold two rules
that apply to every application and compose in it.

Freeze windows are weekly ranges in a time zone, for example Friday 18:00 to
Monday 09:00 Europe/Berlin, or one-off ranges. While a window is open:

- a deploy someone starts in the UI, the API or MCP is refused with the
  window's reason and end time;
- a push, webhook or other automatic deploy is kept in the Held by a freeze
  list instead. Nothing in that list starts on its own. Admins can pick
  Deploy now or Drop.

Owners and admins can deploy through a freeze by typing a reason (the
Override action on the error, Deploy now on a held deploy, or the
`override_freeze` tool). The reason is saved in the audit log.

Deploys need approval turns a member's deploy, or an automatic deploy, into a
request. Requests show in the guards sheet and under Agents > Waiting for you;
an owner or admin approves and the deploy is queued, or rejects it. Owners and
admins deploy straight away. Requests expire after 24 hours. An approved deploy
that lands in a freeze is held, not refused.

## API and MCP

tRPC router `deploys`:

| Procedure | What it does |
| --- | --- |
| `deploys.queue` | Building and waiting deploys with position and estimate |
| `deploys.serviceQueue` | Where one service's deploy stands |
| `deploys.serviceSetting`, `deploys.setServiceSetting` | Also stop a build in progress |
| `deploys.promoteTargets` | The running image, refusal reason and ranked targets |
| `deploys.promote` | Promote an image to another application |
| `deploys.guards`, `deploys.setGuards` | Read and replace an environment's guards |
| `deploys.overrideFreeze` | Deploy during a freeze with a reason (admins) |
| `deploys.heldDeployNow`, `deploys.heldDrop` | Release or drop a held deploy (admins) |

`application.deploy`, `application.redeploy`, `compose.deploy` and
`compose.redeploy` return the outcome: `queued` (with how many waiting deploys
were replaced), `held` or `approval`.

MCP tools: `list_deploy_queue`, `promote_image`, `get_deploy_guards`,
`set_deploy_guards` and `override_freeze` (marked destructive).
