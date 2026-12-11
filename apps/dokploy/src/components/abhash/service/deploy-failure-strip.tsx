import { CircleAlert, FileText, RefreshCcw, Undo2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ShowDeployment } from "~/components/dashboard/application/deployments/show-deployment";
import { AnalyzeLogs } from "~/components/dashboard/docker/logs/analyze-logs";
import { parseLogs } from "~/components/dashboard/docker/logs/utils";
import { DialogAction } from "~/components/shared/dialog-action";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";

interface Props {
	id: string;
	type: "application" | "compose";
	serverId?: string | null;
}

const ERROR_LINE = /\b(error|failed|fatal|exit code|denied|not found)\b/i;

function firstErrorLine(text: string | null | undefined) {
	const lines = (text ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	return lines.find((line) => ERROR_LINE.test(line)) ?? lines[0];
}

export function DeployFailureStrip({ id, type, serverId }: Props) {
	const { data: permissions } = api.user.getPermissions.useQuery();
	const { data: deployments } = api.deployment.allByType.useQuery(
		{ id, type },
		{ enabled: !!permissions?.deployment.read },
	);
	const latest = deployments?.[0];
	const failed = latest?.status === "error";
	const { data: logText } = api.deployment.readLogs.useQuery(
		{ deploymentId: latest?.deploymentId ?? "", tail: 200 },
		{
			enabled: failed && !!latest?.logPath,
			staleTime: Number.POSITIVE_INFINITY,
		},
	);
	const logs = useMemo(() => parseLogs(logText ?? ""), [logText]);
	const [viewing, setViewing] = useState(false);

	const { mutateAsync: rollback, isPending: isRollingBack } =
		api.rollback.rollback.useMutation();
	const { mutateAsync: deployApplication, isPending: isDeployingApp } =
		api.application.deploy.useMutation();
	const { mutateAsync: deployCompose, isPending: isDeployingCompose } =
		api.compose.deploy.useMutation();

	if (!failed || !latest) return null;

	const reason =
		firstErrorLine(latest.errorMessage) ??
		logs.map((log) => log.message).find((line) => ERROR_LINE.test(line)) ??
		"Open the log to see what went wrong.";
	const rollbackTarget =
		type === "application"
			? deployments?.find((row) => row.status === "done" && row.rollback)
			: undefined;
	const canDeploy = !!permissions?.deployment.create;

	return (
		<div
			role="status"
			className="mt-1 rounded-lg border border-red-500/25 bg-red-500/5 px-3 py-2 text-red-700 dark:text-red-400"
		>
			<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
				<p className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
					<CircleAlert className="size-4 shrink-0 text-red-500" />
					<span className="shrink-0 font-medium">Last deploy failed</span>
					<span aria-hidden>·</span>
					<span className="truncate font-mono text-xs" title={reason}>
						{reason}
					</span>
				</p>
				<div className="flex flex-wrap items-center gap-2">
					{latest.logPath && (
						<Button
							size="sm"
							variant="outline"
							onClick={() => setViewing(true)}
						>
							<FileText className="size-4" />
							View log
						</Button>
					)}
					<AnalyzeLogs logs={logs} context="build" label="Analyze" />
					{canDeploy && rollbackTarget?.rollback ? (
						<DialogAction
							title="Roll back"
							description="Run the last good build again. The image is pulled from the registry, which takes a few seconds."
							type="default"
							onClick={async () => {
								await rollback({
									rollbackId: rollbackTarget.rollback.rollbackId,
								})
									.then(() => toast.success("Rollback started"))
									.catch(() => toast.error("Error starting the rollback"));
							}}
						>
							<Button size="sm" variant="outline" isLoading={isRollingBack}>
								<Undo2 className="size-4" />
								Roll back
							</Button>
						</DialogAction>
					) : canDeploy ? (
						<DialogAction
							title="Redeploy"
							description="Pull the source code and build it again."
							type="default"
							onClick={async () => {
								const request =
									type === "application"
										? deployApplication({ applicationId: id })
										: deployCompose({ composeId: id });
								await request
									.then(() => toast.success("Deploy queued"))
									.catch(() => toast.error("Error queueing the deploy"));
							}}
						>
							<Button
								size="sm"
								variant="outline"
								isLoading={isDeployingApp || isDeployingCompose}
							>
								<RefreshCcw className="size-4" />
								Redeploy
							</Button>
						</DialogAction>
					) : null}
				</div>
			</div>
			<ShowDeployment
				serverId={latest.buildServerId || serverId || undefined}
				open={viewing}
				onClose={() => setViewing(false)}
				logPath={latest.logPath}
				errorMessage={latest.errorMessage || ""}
			/>
		</div>
	);
}
