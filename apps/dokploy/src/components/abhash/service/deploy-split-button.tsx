import { ChevronDown, type LucideIcon, Rocket, Terminal } from "lucide-react";
import { type ReactNode, useState } from "react";
import { DockerTerminalModal } from "~/components/dashboard/settings/web-server/docker-terminal-modal";
import { DialogAction } from "~/components/shared/dialog-action";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";

export type DeployState =
	| "never"
	| "deploying"
	| "running"
	| "stopped"
	| "failed";

// Stored status alone can't tell a fresh service from a stopped one; the
// deployment list can, for the types that keep one.
export function deployState(
	status: string | null | undefined,
	deployments?: { length: number } | null,
): DeployState {
	if (status === "running") return "deploying";
	if (deployments && deployments.length === 0) return "never";
	if (status === "error") return "failed";
	if (status === "done") return "running";
	return status === "idle" || deployments ? "stopped" : "never";
}

export interface DeployMenuAction {
	key: string;
	label: string;
	icon: LucideIcon;
	title: string;
	description: string;
	destructive?: boolean;
	extra?: ReactNode;
	onConfirm: () => void | Promise<void>;
}

interface Props {
	deploy?: DeployMenuAction;
	deploying?: boolean;
	actions: DeployMenuAction[];
	terminal?: {
		appName: string;
		serverId?: string | null;
		serviceId?: string;
		appType?: "stack" | "docker-compose";
	};
	settings?: ReactNode;
}

export function DeploySplitButton({
	deploy,
	deploying,
	actions,
	terminal,
	settings,
}: Props) {
	const [confirmKey, setConfirmKey] = useState<string | null>(null);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [terminalOpen, setTerminalOpen] = useState(false);
	const [terminalMounted, setTerminalMounted] = useState(false);

	// Looked up on every render so options like "skip the cache" stay live.
	const confirming = [deploy, ...actions].find(
		(action) => action?.key === confirmKey,
	);
	const hasMenu = actions.length > 0 || !!terminal || !!settings;
	const ask = (key: string) => {
		setConfirmKey(key);
		setConfirmOpen(true);
	};

	if (!deploy && !hasMenu) return null;

	return (
		<>
			<div className="flex items-center">
				{deploy && (
					<Button
						className={hasMenu ? "rounded-r-none" : undefined}
						isLoading={deploying}
						onClick={() => ask(deploy.key)}
					>
						{!deploying && <Rocket className="size-4" />}
						{deploying ? "Deploying" : "Deploy"}
					</Button>
				)}
				{hasMenu && (
					<DropdownMenu modal={false}>
						<DropdownMenuTrigger asChild>
							{deploy ? (
								<Button
									className="rounded-l-none border-l border-l-primary-foreground/25 px-2"
									aria-label="More deploy actions"
								>
									<ChevronDown className="size-4" />
								</Button>
							) : (
								<Button variant="outline">
									Actions
									<ChevronDown className="size-4" />
								</Button>
							)}
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="w-52">
							{actions.map((action) => (
								<DropdownMenuItem
									key={action.key}
									variant={action.destructive ? "destructive" : "default"}
									onSelect={() => ask(action.key)}
								>
									<action.icon className="size-4" />
									{action.label}
								</DropdownMenuItem>
							))}
							{terminal && (
								<DropdownMenuItem
									onSelect={() => {
										setTerminalMounted(true);
										setTerminalOpen(true);
									}}
								>
									<Terminal className="size-4" />
									Open terminal
								</DropdownMenuItem>
							)}
							{settings && (
								<>
									{(actions.length > 0 || terminal) && (
										<DropdownMenuSeparator />
									)}
									<DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
										Deploy settings
									</DropdownMenuLabel>
									{settings}
								</>
							)}
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
			<DialogAction
				open={confirmOpen}
				onOpenChange={setConfirmOpen}
				title={confirming?.title}
				description={confirming?.description}
				type={confirming?.destructive ? "destructive" : "default"}
				extra={confirming?.extra}
				onClick={() => {
					void confirming?.onConfirm();
				}}
			/>
			{terminal && terminalMounted && (
				<DockerTerminalModal
					appName={terminal.appName}
					serverId={terminal.serverId || ""}
					serviceId={terminal.serviceId}
					appType={terminal.appType}
					open={terminalOpen}
					onOpenChange={setTerminalOpen}
				/>
			)}
		</>
	);
}
