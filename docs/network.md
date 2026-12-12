# Network

Infrastructure > Network runs the active secure network (NetBird, Tailscale or Headscale) from Dokploy: its devices, access rules, routes, DNS, join keys, device checks and policy file. Owners and admins can open it. The provider itself is still added and switched in Settings > Secure network.

Dokploy only offers what the provider's API offers. If an endpoint answers 404 (an older release, or a feature the provider doesn't have), the tab says it isn't offered instead of showing an error.

| | NetBird | Tailscale | Headscale |
| --- | --- | --- | --- |
| Devices: rename, remove | yes | yes | yes |
| Approve new devices | peer approval | authorize | no (register with the CLI) |
| Key expiry on or off | yes | yes | no |
| Groups or tags | groups: create, rename, members, delete | tags per device | tags per device |
| Access rules | turn on and off; edit in network.json | edit in the policy file | edit in the policy file |
| Routes and exit nodes | routes on and off, networks shown | approve per device | approve per node (0.26+), or the routes API before that |
| DNS | nameserver groups, search domains | nameservers, MagicDNS, search paths | read-only, it lives in config.yaml |
| Join keys | setup keys | auth keys | pre-auth keys |
| Device checks | posture checks: create and attach | `postures` in the policy file | `postures` in the policy file |

## Dokploy's own entries

Dokploy writes a few things into the network: the `<prefix>-control` and `<prefix>-servers` groups and the `<prefix>-control-to-servers` and `<prefix>-swarm` policies on NetBird, and the matching `tag:<prefix>-*` owners and grants on Tailscale and Headscale. The prefix is `dokploy` unless you changed it. These show with a Dokploy badge. Edits to them from this page or the policy file are refused, and editing a device's tags keeps the `tag:<prefix>-*` ones it already has; change the SSH port or swarm setting in Settings > Secure network and Dokploy updates them.

Under Devices, open the menu of the machine Dokploy runs on and pick **This is Dokploy's machine**. Dokploy then keeps it in `<prefix>-control` (or gives it `tag:<prefix>-control`), so the rule that lets Dokploy reach servers over SSH matches it.

## The policy file

Tailscale's file is read and written as HuJSON, so comments survive. Saves carry the ETag in `If-Match`. Headscale's file goes through `/api/v1/policy` when Headscale runs with `policy.mode: database`; in file mode it is shown read-only. NetBird has no policy file, so Dokploy writes `network.json` from its groups, policies, routes, nameserver groups and posture checks, all referenced by name. Applying it compares the file with the network and makes the API calls in order: device checks, groups, then policies, routes and nameservers; deletes run the other way round.

**Check** validates the file (Tailscale's validate endpoint, Headscale's policy check on 0.29+, a schema and reference check for network.json) and shows each changed line. **Apply** checks again and refuses when:

- the file changes or removes one of Dokploy's entries,
- it would remove the control to servers SSH rule, or a drop rule would block it,
- someone changed the policy since you opened it. Reload, or look at their change first.

## History

Every apply records a version. Every 5 minutes Dokploy also reads the provider, syncs devices to servers, and records a version marked "Provider dashboard" if the file changed outside Dokploy. Pick two versions to compare them. **Restore this version** loads one into the editor; it goes through Check and Apply like any edit.

## Keeping it in a repository

In the Policy file tab, link a file in a repository the GitHub App can read, for example `network/policy.hujson` or `network/network.json`. A push to the branch that changes the file is checked and applied, and recorded as "Repository". If the check fails the network is left as it was and your notification channels get the reason. With **Open pull requests for outside changes** on, a change made in Dokploy or in the provider's dashboard comes back as a pull request on that file.
