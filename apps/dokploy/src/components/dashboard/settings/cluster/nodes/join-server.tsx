import { ServerIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { CardContent } from "~/components/ui/card";
import {
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { RadioGroup, RadioGroupItem } from "~/components/ui/radio-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { api, type RouterOutputs } from "~/utils/api";

type JoinResult = RouterOutputs["cluster"]["joinServer"];

const ROLES = [
	{
		value: "worker",
		label: "Worker",
		hint: "Runs containers the managers schedule on it.",
	},
	{
		value: "manager",
		label: "Manager",
		hint: "Also keeps the cluster's state. Use an odd number of managers.",
	},
] as const;

interface Props {
	serverId?: string;
}

export const JoinServer = ({ serverId }: Props) => {
	const utils = api.useUtils();
	const { data, isPending, error, isError } = api.cluster.joinOptions.useQuery({
		serverId,
	});
	const join = api.cluster.joinServer.useMutation();
	const [joinServerId, setJoinServerId] = useState("");
	const [role, setRole] = useState<"worker" | "manager">("worker");
	const [address, setAddress] = useState("");
	const [leaveCurrentSwarm, setLeaveCurrentSwarm] = useState(false);
	const [result, setResult] = useState<JoinResult | null>(null);

	useEffect(() => {
		if (data?.address) setAddress((current) => current || data.address);
	}, [data?.address]);

	const picked = data?.servers.find((s) => s.serverId === joinServerId);

	const onJoin = async () => {
		setResult(null);
		try {
			const joined = await join.mutateAsync({
				serverId,
				joinServerId,
				role,
				address,
				leaveCurrentSwarm,
			});
			setResult(joined);
			toast.success(`${picked?.name ?? "The server"} joined the cluster`);
			await utils.cluster.getNodes.invalidate();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Could not join");
		}
	};

	return (
		<CardContent className="sm:max-w-4xl flex flex-col gap-4 px-0">
			<DialogHeader>
				<DialogTitle>Join one of your servers</DialogTitle>
				<DialogDescription>
					Dokploy connects to the server over SSH and runs the join command for
					you.
				</DialogDescription>
			</DialogHeader>
			{isError && <AlertBlock type="error">{error?.message}</AlertBlock>}
			{isPending ? (
				<div className="flex flex-col gap-4" role="status" aria-label="Loading">
					<Skeleton className="h-9 w-full" />
					<div className="grid gap-3 sm:grid-cols-2">
						<Skeleton className="h-16" />
						<Skeleton className="h-16" />
					</div>
					<Skeleton className="h-9 w-full" />
				</div>
			) : data && data.servers.length === 0 ? (
				<EmptyState
					icon={ServerIcon}
					title="No servers to join yet"
					description="Servers you connect to Dokploy show up here, ready to join this cluster."
					hints={[
						"Add the machine under Servers and let Dokploy set it up.",
						"Come back here and pick it.",
						"Or use the Worker and Manager tabs to join any machine by hand.",
					]}
				/>
			) : data ? (
				<div className="flex flex-col gap-4">
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="join-server">Server</Label>
						<Select value={joinServerId} onValueChange={setJoinServerId}>
							<SelectTrigger id="join-server">
								<SelectValue placeholder="Pick a server" />
							</SelectTrigger>
							<SelectContent>
								{data.servers.map((s) => (
									<SelectItem key={s.serverId} value={s.serverId}>
										<span className="flex items-center gap-2">
											{s.name}
											<span className="font-mono text-xs text-muted-foreground">
												{s.ipAddress}
											</span>
										</span>
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>

					<div className="flex flex-col gap-1.5">
						<Label>Role</Label>
						<RadioGroup
							value={role}
							onValueChange={(value) => setRole(value as typeof role)}
							className="grid gap-3 sm:grid-cols-2"
						>
							{ROLES.map((option) => (
								<Label
									key={option.value}
									htmlFor={`join-role-${option.value}`}
									className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal transition-colors hover:bg-muted/40 has-[[data-state=checked]]:border-primary"
								>
									<RadioGroupItem
										id={`join-role-${option.value}`}
										value={option.value}
										className="mt-0.5"
									/>
									<span className="flex flex-col gap-0.5">
										<span className="text-sm font-medium">{option.label}</span>
										<span className="text-[13px] text-muted-foreground">
											{option.hint}
										</span>
									</span>
								</Label>
							))}
						</RadioGroup>
					</div>

					<div className="flex flex-col gap-1.5">
						<Label htmlFor="join-address">Manager address</Label>
						<Input
							id="join-address"
							className="font-mono text-xs"
							value={address}
							placeholder="10.0.0.2"
							onChange={(event) => setAddress(event.target.value)}
						/>
						<p className="text-[13px] text-muted-foreground">
							The address this cluster's manager advertises. If the server only
							reaches it over a private or mesh network, enter that address
							instead, such as its 100.x NetBird IP.
						</p>
					</div>

					<div className="flex items-start justify-between gap-4 rounded-lg border p-3">
						<div className="flex flex-col gap-0.5">
							<Label htmlFor="join-leave">Leave its current swarm first</Label>
							<p className="text-[13px] text-muted-foreground">
								Servers Dokploy sets up start in a swarm of their own. Dokploy
								only leaves it when that swarm runs nothing and the server has
								no Dokploy services.
							</p>
						</div>
						<Switch
							id="join-leave"
							checked={leaveCurrentSwarm}
							onCheckedChange={setLeaveCurrentSwarm}
						/>
					</div>

					<AlertBlock type="warning">
						Joining moves nothing. Services already on the server stay where
						they are, and apps only spread to it once you turn on replicas or
						high availability. The server needs the same CPU architecture as the
						cluster, and ports 2377, 7946 and 4789 open between them.
					</AlertBlock>

					{result && (
						<AlertBlock type="success">
							{result.ready
								? `Joined as node ${result.nodeId.slice(0, 12)} and ready.`
								: `Joined as node ${result.nodeId.slice(0, 12)}. It isn't ready yet; check the node list in a minute.`}
							{result.labelled &&
								" Labelled dokploy.server so placement rules can target it."}
							{result.leftSwarm &&
								" It left its old swarm, so re-run setup on it to reattach Traefik to the cluster network."}
						</AlertBlock>
					)}

					<div className="flex justify-end">
						<DialogAction
							title={`Join ${picked?.name ?? "this server"} as a ${role}?`}
							type="default"
							description={
								leaveCurrentSwarm
									? `Dokploy will run docker swarm leave --force on ${picked?.name}, then join it to this cluster and wait until it is ready.`
									: `Dokploy will run docker swarm join on ${picked?.name} and wait until it is ready.`
							}
							onClick={onJoin}
						>
							<Button
								disabled={!joinServerId || !address.trim()}
								isLoading={join.isPending}
							>
								Join server
							</Button>
						</DialogAction>
					</div>
				</div>
			) : null}
		</CardContent>
	);
};
