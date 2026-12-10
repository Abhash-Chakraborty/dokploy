import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { Activity, Cloud, Loader2, Play, Square, Trash2 } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import {
	Form,
	FormControl,
	FormDescription,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "~/components/ui/form";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api } from "~/utils/api";

const formSchema = z.object({
	name: z.string().trim().min(1, "Name is required"),
	token: z
		.string()
		.trim()
		.min(32, "That doesn't look like a connector token")
		.regex(/^[A-Za-z0-9+/=_-]+$/, "Token contains unexpected characters"),
	serverId: z.string(),
});

type FormValues = z.infer<typeof formSchema>;

const StatusBadge = ({ status }: { status: string }) => {
	if (status === "running") return <Badge variant="green">Connected</Badge>;
	if (status === "error") return <Badge variant="destructive">Error</Badge>;
	if (status === "stopped") return <Badge variant="secondary">Stopped</Badge>;
	return <Badge variant="secondary">Not started</Badge>;
};

const AddTunnel = ({ onDone }: { onDone: () => void }) => {
	const [open, setOpen] = useState(false);
	const { data: servers } = api.server.all.useQuery();
	const { mutateAsync, isPending } = api.cloudflareTunnel.create.useMutation();

	const form = useForm<FormValues>({
		resolver: zodResolver(formSchema),
		defaultValues: { name: "", token: "", serverId: "local" },
	});

	const onSubmit = async (values: FormValues) => {
		try {
			await mutateAsync({
				name: values.name,
				token: values.token,
				serverId: values.serverId === "local" ? null : values.serverId,
			});
			toast.success("Tunnel added. Start it to connect.");
			setOpen(false);
			form.reset();
			onDone();
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "Could not add the tunnel",
			);
		}
	};

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button>Add tunnel</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Add Cloudflare tunnel</DialogTitle>
					<DialogDescription>
						Create the tunnel in Cloudflare Zero Trust, then paste its connector
						token here. Ingress rules stay in Cloudflare; this runs the
						connector.
					</DialogDescription>
				</DialogHeader>
				<Form {...form}>
					<form
						onSubmit={form.handleSubmit(onSubmit)}
						className="flex flex-col gap-4"
						id="tunnel-form"
					>
						<FormField
							control={form.control}
							name="name"
							render={({ field }) => (
								<FormItem>
									<FormLabel>Name</FormLabel>
									<FormControl>
										<Input placeholder="Production tunnel" {...field} />
									</FormControl>
									<FormMessage />
								</FormItem>
							)}
						/>
						<FormField
							control={form.control}
							name="token"
							render={({ field }) => (
								<FormItem>
									<FormLabel>Connector token</FormLabel>
									<FormControl>
										<Input
											type="password"
											placeholder="eyJhIjoi…"
											autoComplete="off"
											{...field}
										/>
									</FormControl>
									<FormDescription>
										Stored write-only — it can be replaced but never read back.
									</FormDescription>
									<FormMessage />
								</FormItem>
							)}
						/>
						<FormField
							control={form.control}
							name="serverId"
							render={({ field }) => (
								<FormItem>
									<FormLabel>Server</FormLabel>
									<Select onValueChange={field.onChange} value={field.value}>
										<FormControl>
											<SelectTrigger>
												<SelectValue />
											</SelectTrigger>
										</FormControl>
										<SelectContent>
											<SelectItem value="local">Dokploy host</SelectItem>
											{servers?.map((server) => (
												<SelectItem
													key={server.serverId}
													value={server.serverId}
												>
													{server.name}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
									<FormMessage />
								</FormItem>
							)}
						/>
					</form>
				</Form>
				<DialogFooter>
					<Button type="submit" form="tunnel-form" isLoading={isPending}>
						Add
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

export const ShowCloudflareTunnels = () => {
	const {
		data: tunnels,
		isPending,
		refetch,
	} = api.cloudflareTunnel.all.useQuery();
	const deploy = api.cloudflareTunnel.deploy.useMutation();
	const stop = api.cloudflareTunnel.stop.useMutation();
	const remove = api.cloudflareTunnel.remove.useMutation();
	const status = api.cloudflareTunnel.status.useMutation();

	const act = async (fn: () => Promise<unknown>, ok: string, bad: string) => {
		try {
			await fn();
			toast.success(ok);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : bad);
		}
		await refetch();
	};

	return (
		<PageContainer>
			<PageHeader
				title="Cloudflare tunnels"
				description="Serve a host that has no public IP and no open inbound ports. The connector dials out to Cloudflare's edge."
				actions={<AddTunnel onDone={() => refetch()} />}
			/>
			<div>
				{isPending ? (
					<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
						<Loader2 className="size-4 animate-spin" />
						Loading…
					</div>
				) : !tunnels || tunnels.length === 0 ? (
					<EmptyState
						icon={Cloud}
						title="No tunnels yet"
						description="Useful for homelab and behind-NAT hosts, where opening ports isn't an option."
					/>
				) : (
					<ul className="flex flex-col divide-y divide-border/70 border-y border-border/70">
						{tunnels.map((tunnel) => (
							<li
								key={tunnel.cloudflareTunnelId}
								className="flex min-h-14 flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
							>
								<div className="flex min-w-0 flex-col gap-0.5">
									<div className="flex flex-wrap items-center gap-2">
										<span className="text-sm font-medium">{tunnel.name}</span>
										<StatusBadge status={tunnel.status} />
									</div>
									{tunnel.statusMessage && (
										<span className="text-[13px] text-destructive">
											{tunnel.statusMessage}
										</span>
									)}
								</div>
								<div className="flex shrink-0 flex-wrap items-center gap-2">
									<Button
										variant="outline"
										size="sm"
										isLoading={status.isPending}
										onClick={async () => {
											const result = await status
												.mutateAsync({
													cloudflareTunnelId: tunnel.cloudflareTunnelId,
												})
												.catch(() => null);
											if (result?.connections) {
												toast.success(result.detail);
											} else {
												toast.error(
													result?.detail ?? "Could not read the status",
												);
											}
											await refetch();
										}}
									>
										{status.isPending ? null : <Activity className="size-4" />}
										Check
									</Button>
									{tunnel.status === "running" ? (
										<Button
											variant="outline"
											size="sm"
											isLoading={stop.isPending}
											onClick={() =>
												act(
													() =>
														stop.mutateAsync({
															cloudflareTunnelId: tunnel.cloudflareTunnelId,
														}),
													"Connector stopped",
													"Could not stop the connector",
												)
											}
										>
											<Square className="size-4" />
											Stop
										</Button>
									) : (
										<Button
											variant="outline"
											size="sm"
											isLoading={deploy.isPending}
											onClick={() =>
												act(
													() =>
														deploy.mutateAsync({
															cloudflareTunnelId: tunnel.cloudflareTunnelId,
														}),
													"Connector started",
													"Could not start the connector",
												)
											}
										>
											<Play className="size-4" />
											Start
										</Button>
									)}
									<DialogAction
										title="Delete tunnel"
										description="This stops the connector on that host and removes the tunnel."
										type="destructive"
										onClick={() =>
											act(
												() =>
													remove.mutateAsync({
														cloudflareTunnelId: tunnel.cloudflareTunnelId,
													}),
												"Tunnel deleted",
												"Could not delete the tunnel",
											)
										}
									>
										<Button
											aria-label="Delete"
											variant="ghost"
											size="icon"
											className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
										>
											<Trash2 className="size-4" />
										</Button>
									</DialogAction>
								</div>
							</li>
						))}
					</ul>
				)}
			</div>
		</PageContainer>
	);
};
