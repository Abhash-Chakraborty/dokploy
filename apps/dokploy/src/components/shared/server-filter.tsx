import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Loader2, PlusIcon, ServerIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { EmptyState } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api } from "~/utils/api";

const DOKPLOY_SERVER = "dokploy-server";

interface Props {
	/**
	 * With `inlinePicker` the selector is handed to the page as the second
	 * argument, so it can sit in the page's own header row.
	 */
	children: (serverId?: string, picker?: ReactNode) => ReactNode;
	/** Optional actions rendered inline with the server selector (top-right),
	 * e.g. an "Add node" button on the cluster page. Receives the selected
	 * serverId so the action can target the current server. */
	actions?: (serverId?: string) => ReactNode;
	/** Rendered on the left of the selector's row, e.g. the page's tabs. */
	leading?: ReactNode;
	inlinePicker?: boolean;
	hidePicker?: boolean;
}

export const ServerFilter = ({
	children,
	actions,
	leading,
	inlinePicker = false,
	hidePicker = false,
}: Props) => {
	const navigate = useNavigate();
	const search = useSearch({ strict: false });
	const { data: servers, isLoading: isLoadingServers } =
		api.server.withSSHKey.useQuery();
	const { data: isCloud, isLoading: isLoadingCloud } =
		api.settings.isCloud.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();

	const queryServerId =
		typeof search.serverId === "string" ? search.serverId : undefined;

	const selectedServer = servers?.find(
		(server) => server.serverId === queryServerId,
	);
	// Cloud has no local Dokploy server, so fall back to the first remote server
	const serverId = selectedServer
		? selectedServer.serverId
		: isCloud
			? servers?.[0]?.serverId
			: undefined;

	const setServerId = (value: string) => {
		navigate({
			to: ".",
			search: (prev) => ({
				...prev,
				serverId: value === DOKPLOY_SERVER ? undefined : value,
			}),
			replace: true,
		});
	};

	if (isLoadingServers || isLoadingCloud) {
		return (
			<div className="flex items-center gap-2 py-4 text-[13px] text-muted-foreground">
				<Loader2 className="size-4 animate-spin" />
				Loading...
			</div>
		);
	}

	if (isCloud && !servers?.length) {
		return (
			<EmptyState
				icon={ServerIcon}
				title="No servers yet"
				description={
					permissions?.server.create
						? "This section works on your remote servers. Add a server to manage it here."
						: "This section works on your remote servers. Ask an administrator to add one."
				}
				action={
					permissions?.server.create ? (
						<Button asChild size="sm">
							<Link to="/dashboard/servers">
								<PlusIcon className="size-4" />
								Add server
							</Link>
						</Button>
					) : undefined
				}
			/>
		);
	}

	const picker =
		!hidePicker && servers?.length ? (
			<Select value={serverId ?? DOKPLOY_SERVER} onValueChange={setServerId}>
				<SelectTrigger
					id="server-filter"
					size="sm"
					className="w-fit min-w-[200px]"
				>
					<div className="flex items-center gap-2">
						<ServerIcon className="size-4 text-muted-foreground" />
						<SelectValue placeholder="Select a server" />
					</div>
				</SelectTrigger>
				<SelectContent>
					<SelectGroup>
						<SelectLabel>Servers</SelectLabel>
						{!isCloud && (
							<SelectItem value={DOKPLOY_SERVER}>
								<div className="flex items-center gap-2">
									<span>Dokploy server</span>
									<Badge
										variant="secondary"
										className="text-[10px] px-1.5 py-0"
									>
										Local
									</Badge>
								</div>
							</SelectItem>
						)}
						{servers?.map((server) => (
							<SelectItem key={server.serverId} value={server.serverId}>
								<div className="flex items-center gap-2">
									<span>{server.name}</span>
									<span className="text-xs text-muted-foreground">
										{server.ipAddress}
									</span>
								</div>
							</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
		) : null;

	const controls =
		picker || actions ? (
			<div className="flex shrink-0 items-center gap-2">
				{picker}
				{actions?.(serverId)}
			</div>
		) : null;

	return (
		<div className="flex flex-col gap-4 w-full">
			{!inlinePicker && (leading || controls) && (
				<div className="flex w-full items-center justify-between gap-3">
					<div className="no-scrollbar min-w-0 flex-1 overflow-x-auto overflow-y-hidden">
						{leading}
					</div>
					{controls}
				</div>
			)}
			<Fragment key={serverId ?? DOKPLOY_SERVER}>
				{children(serverId, inlinePicker ? controls : undefined)}
			</Fragment>
		</div>
	);
};
