import { TextCursorInput } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	type LogLine,
	parseLogs,
} from "~/components/dashboard/docker/logs/utils";
import { AlertBlock } from "~/components/shared/alert-block";
import { DrawerLogs } from "~/components/shared/drawer-logs";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { api } from "~/utils/api";

type RenameType =
	| "application"
	| "compose"
	| "postgres"
	| "mysql"
	| "mariadb"
	| "mongo"
	| "redis"
	| "libsql";

interface Props {
	id: string;
	type: RenameType;
	appName?: string | null;
	/** The display name, offered as the new app name. */
	name?: string | null;
}

const suggest = (name?: string | null) =>
	(name ?? "")
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 63);

const bytes = (value: number | null) => {
	if (value === null) return "size unknown";
	const mib = value / (1024 * 1024);
	if (mib < 1) return `${Math.max(1, Math.round(value / 1024))} KiB`;
	if (mib < 1024) return `${mib.toFixed(1)} MiB`;
	return `${(mib / 1024).toFixed(2)} GiB`;
};

export const RenameService = ({ id, type, appName, name }: Props) => {
	const utils = api.useUtils();
	const [isOpen, setIsOpen] = useState(false);
	const [newAppName, setNewAppName] = useState(suggest(name));
	const [checked, setChecked] = useState<string | null>(null);
	const [updateReferences, setUpdateReferences] = useState(true);
	const [keepAlias, setKeepAlias] = useState(true);
	const [running, setRunning] = useState(false);
	const [request, setRequest] = useState<{
		newAppName: string;
		updateReferences: boolean;
		keepAlias: boolean;
	} | null>(null);
	const [logs, setLogs] = useState<LogLine[]>([]);
	const [drawer, setDrawer] = useState(false);

	const plan = api.rename.plan.useQuery(
		{ serviceType: type, serviceId: id, newAppName: checked ?? "" },
		{ enabled: isOpen && !!checked, retry: false },
	);

	api.rename.start.useSubscription(
		{
			serviceType: type,
			serviceId: id,
			newAppName: request?.newAppName ?? "",
			updateReferences: request?.updateReferences ?? true,
			keepAlias: request?.keepAlias ?? true,
		},
		{
			enabled: running && request !== null,
			onData(line) {
				setLogs((prev) => [...prev, ...parseLogs(line)]);
				if (line.startsWith("Rename completed")) {
					setRunning(false);
					toast.success("App name changed");
					utils.invalidate();
				} else if (line.startsWith("Rename failed")) {
					setRunning(false);
					toast.error("Rename failed, see the log");
					utils.invalidate();
				}
			},
			onError(error) {
				setRunning(false);
				toast.error(error.message);
			},
		},
	);

	const ready = !!plan.data && checked === newAppName;
	const isCompose = type === "compose";
	const isDatabase = type !== "application" && !isCompose;

	return (
		<>
			<Dialog
				open={isOpen}
				onOpenChange={(open) => {
					setIsOpen(open);
					if (!open) setChecked(null);
				}}
			>
				<DialogTrigger asChild>
					<Button
						variant="ghost"
						size="icon"
						aria-label="Rename app name"
						title="Rename app name"
						isLoading={running}
					>
						<TextCursorInput className="size-4" />
					</Button>
				</DialogTrigger>
				<DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
					<DialogHeader>
						<DialogTitle>Rename app name</DialogTitle>
						<DialogDescription>
							The app name is what the server calls this service: the Swarm
							service or compose project, its volumes and its internal host
							name. It is now <span className="font-mono">{appName}</span>.
						</DialogDescription>
					</DialogHeader>
					<div className="grid gap-2">
						<Label htmlFor="rename-app-name">New app name</Label>
						<div className="flex gap-2">
							<Input
								id="rename-app-name"
								className="font-mono"
								value={newAppName}
								onChange={(e) => setNewAppName(e.target.value)}
							/>
							<Button
								variant="secondary"
								onClick={() => setChecked(newAppName)}
								isLoading={plan.isFetching}
								disabled={!newAppName}
							>
								Check
							</Button>
						</div>
					</div>
					{plan.error && checked === newAppName && (
						<AlertBlock type="error">{plan.error.message}</AlertBlock>
					)}
					{ready && plan.data && (
						<div className="grid gap-4 text-sm">
							<div>
								<p className="font-medium mb-1">What happens</p>
								<ol className="list-decimal pl-5 space-y-1">
									{plan.data.steps.map((step) => (
										<li key={step}>{step}</li>
									))}
								</ol>
							</div>
							<div>
								<p className="font-medium mb-1">Downtime</p>
								<p className="text-muted-foreground">{plan.data.downtime}</p>
							</div>
							{plan.data.volumes.length > 0 && (
								<div>
									<p className="font-medium mb-1">Volumes</p>
									<ul className="space-y-1 font-mono text-xs">
										{plan.data.volumes.map((v) => (
											<li key={v.from}>
												{v.from}
												{v.to
													? ` → ${v.to} (${bytes(v.sizeBytes)})`
													: " (keeps its name)"}
											</li>
										))}
									</ul>
								</div>
							)}
							{plan.data.references.length > 0 && (
								<div className="flex items-start gap-2">
									<Checkbox
										id="rename-references"
										checked={updateReferences}
										onCheckedChange={(v) => setUpdateReferences(v === true)}
									/>
									<Label htmlFor="rename-references" className="leading-5">
										Point these services at the new name and redeploy them:{" "}
										{plan.data.references
											.map((r) => `${r.name} (${r.keys.join(", ")})`)
											.join("; ")}
									</Label>
								</div>
							)}
							{plan.data.keepsAlias && (
								<div className="flex items-start gap-2">
									<Checkbox
										id="rename-alias"
										checked={keepAlias}
										onCheckedChange={(v) => setKeepAlias(v === true)}
									/>
									<Label htmlFor="rename-alias" className="leading-5">
										Keep answering to{" "}
										<span className="font-mono">{appName}</span> as a network
										alias
										{isDatabase
											? ". Apps connect to a database by its app name; without the alias, any connection string you haven't updated stops working."
											: "."}
									</Label>
								</div>
							)}
							<AlertBlock type="warning">
								<ul className="list-disc pl-4 space-y-1">
									{plan.data.warnings.map((w) => (
										<li key={w}>{w}</li>
									))}
								</ul>
							</AlertBlock>
						</div>
					)}
					<DialogFooter>
						<Button variant="secondary" onClick={() => setIsOpen(false)}>
							Cancel
						</Button>
						<Button
							disabled={!ready}
							isLoading={running}
							onClick={() => {
								setRequest({ newAppName, updateReferences, keepAlias });
								setLogs([]);
								setDrawer(true);
								setRunning(true);
								setIsOpen(false);
							}}
						>
							Rename
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<DrawerLogs
				isOpen={drawer}
				onClose={() => setDrawer(false)}
				filteredLogs={logs}
			/>
		</>
	);
};
