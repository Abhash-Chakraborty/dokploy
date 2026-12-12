import { AlertBlock } from "~/components/shared/alert-block";
import { Badge } from "~/components/ui/badge";
import { api } from "~/utils/api";

/**
 * CI jobs run privileged Docker. On a server that also runs apps, a hostile
 * job could reach them, so this says so where servers are picked.
 */
export const RunnerIsolationHint = ({ serverId }: { serverId?: string }) => {
	const { data } = api.securityCenter.runnerIsolation.useQuery(undefined, {
		staleTime: 60_000,
	});
	if (!data?.ciEnabled) return null;
	const shared = serverId
		? data.shared.filter((s) => s.id === serverId)
		: data.shared;
	if (shared.length === 0) return null;
	const names = shared.map(
		(s) => `${s.name} (${s.services} service${s.services === 1 ? "" : "s"})`,
	);
	return (
		<AlertBlock type="warning">
			{serverId
				? "This server runs your apps and also takes CI jobs. CI jobs run privileged Docker, so a hostile job could reach these apps. A build-only server keeps them apart."
				: `CI jobs run privileged Docker, and ${names.join(", ")} also ${shared.length === 1 ? "runs" : "run"} your apps. A build-only server keeps a hostile job away from them.`}
		</AlertBlock>
	);
};

/** A chip on a server's row when it runs apps and also takes CI jobs. */
export const SharedCiBadge = ({ serverId }: { serverId: string }) => {
	const { data } = api.securityCenter.runnerIsolation.useQuery(undefined, {
		staleTime: 60_000,
		retry: false,
	});
	if (!data?.ciEnabled || !data.shared.some((s) => s.id === serverId))
		return null;
	return (
		<Badge
			variant="orange"
			className="text-[10px]"
			title="This server runs your apps and also takes CI jobs, which run privileged Docker. A build-only server keeps them apart."
		>
			apps + CI
		</Badge>
	);
};
