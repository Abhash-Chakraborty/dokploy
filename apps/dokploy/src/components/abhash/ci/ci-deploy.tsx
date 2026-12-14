import { formatDistanceToNow } from "date-fns";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

/**
 * "Deploy when CI passes" for a service built from GitHub: pick a workflow
 * and branch, and optionally a variable that gets the commit, such as an
 * image tag. Shown only to admins, who can change it.
 */
export const CiDeployCard = ({
	serviceType,
	serviceId,
}: {
	serviceType: "application" | "compose";
	serviceId: string;
}) => {
	const utils = api.useUtils();
	const { data, isError } = api.ci.deployRule.useQuery(
		{ serviceType, serviceId },
		{ refetchInterval: 30_000, retry: false },
	);
	const rule = data?.rule ?? null;
	const [workflow, setWorkflow] = useState("");
	const [branch, setBranch] = useState("");
	const [envVar, setEnvVar] = useState("");
	const [shaLength, setShaLength] = useState(12);

	useEffect(() => {
		if (!data) return;
		setWorkflow(data.rule?.workflow ?? data.workflows[0]?.file ?? "");
		setBranch(data.rule?.branch ?? data.github?.branch ?? "main");
		setEnvVar(data.rule?.envVar ?? "");
		setShaLength(data.rule?.shaLength ?? 12);
	}, [data]);

	const refresh = () =>
		utils.ci.deployRule.invalidate({ serviceType, serviceId });
	const save = api.ci.saveDeployRule.useMutation({
		onSuccess: () => {
			toast.success("Saved. Dokploy deploys when the workflow passes.");
			void refresh();
		},
		onError: (error) => toast.error(error.message),
	});
	const remove = api.ci.removeDeployRule.useMutation({
		onSuccess: () => {
			toast.success("Stopped deploying from CI");
			void refresh();
		},
		onError: (error) => toast.error(error.message),
	});

	// Admin-only endpoint: everyone else simply doesn't see the card.
	if (isError || !data || !data.github) return null;

	const submit = (enabled: boolean) =>
		save.mutate({
			serviceType,
			serviceId,
			enabled,
			workflow: workflow.trim(),
			branch: branch.trim(),
			envVar: envVar.trim() || null,
			shaLength,
		});

	return (
		<Card>
			<CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
				<div className="flex flex-col gap-1.5">
					<CardTitle className="text-base">Deploy when CI passes</CardTitle>
					<CardDescription>
						When a run of the workflow succeeds on the branch for a newer
						commit, Dokploy sets the variable to the commit and deploys, once
						per run. No API key needed.
					</CardDescription>
				</div>
				{rule && (
					<Switch
						checked={rule.enabled}
						disabled={save.isPending}
						onCheckedChange={(enabled) => submit(enabled)}
						aria-label="Deploy when CI passes"
					/>
				)}
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="ci-deploy-workflow">Workflow</Label>
						<Input
							id="ci-deploy-workflow"
							list="ci-deploy-workflows"
							value={workflow}
							placeholder="release.yml"
							onChange={(e) => setWorkflow(e.target.value)}
						/>
						<datalist id="ci-deploy-workflows">
							{data.workflows.map((w) => (
								<option key={w.file} value={w.file}>
									{w.name}
								</option>
							))}
						</datalist>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="ci-deploy-branch">Branch</Label>
						<Input
							id="ci-deploy-branch"
							value={branch}
							placeholder="main"
							onChange={(e) => setBranch(e.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="ci-deploy-var">Variable (optional)</Label>
						<Input
							id="ci-deploy-var"
							value={envVar}
							placeholder="IMAGE_TAG"
							onChange={(e) => setEnvVar(e.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="ci-deploy-length">Commit characters</Label>
						<Input
							id="ci-deploy-length"
							type="number"
							min={7}
							max={40}
							value={shaLength}
							onChange={(e) => setShaLength(Number(e.target.value) || 12)}
						/>
					</div>
				</div>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<p className="text-[13px] text-muted-foreground">
						{rule?.lastError ? (
							<span className="text-status-failed">{rule.lastError}</span>
						) : rule?.lastSha ? (
							<>
								Last deployed {rule.lastSha.slice(0, 12)} from{" "}
								{data.github.repo}
								{rule.lastDeployedAt
									? `, ${formatDistanceToNow(new Date(rule.lastDeployedAt), { addSuffix: true })}`
									: ""}
							</>
						) : rule ? (
							`Waiting for a green run of ${rule.workflow} on ${rule.branch}`
						) : (
							`Follows ${data.github.repo}`
						)}
					</p>
					<div className="flex gap-2">
						{rule && (
							<Button
								variant="ghost"
								size="sm"
								disabled={remove.isPending}
								onClick={() => remove.mutate({ serviceType, serviceId })}
							>
								Remove
							</Button>
						)}
						<Button
							size="sm"
							disabled={!workflow.trim() || !branch.trim() || save.isPending}
							onClick={() => submit(rule?.enabled ?? true)}
						>
							{rule ? "Save" : "Turn on"}
						</Button>
					</div>
				</div>
			</CardContent>
		</Card>
	);
};
