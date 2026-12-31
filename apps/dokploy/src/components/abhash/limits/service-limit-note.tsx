import { Gauge } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Tile } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import { NumberInputWithSteps } from "~/components/ui/number-input";
import { Switch } from "~/components/ui/switch";
import { api, type RouterInputs, type RouterOutputs } from "~/utils/api";
import {
	CPU_STEP,
	cpuConverter,
	MEMORY_STEP_MB,
	memoryConverter,
	showCpu,
	showMemory,
} from "./units";

type Kind = RouterInputs["resourceLimitProfile"]["forService"]["type"];
type ServiceLimits = RouterOutputs["resourceLimitProfile"]["forService"];

interface Props {
	id: string;
	type: Kind;
}

/** Compose files have no fields for this in Dokploy, so an exception carries its own caps. */
const ComposeCaps = ({ id, data }: { id: string; data: ServiceLimits }) => {
	const utils = api.useUtils();
	const [memory, setMemory] = useState(data.overrideMemoryLimit ?? "");
	const [cpu, setCpu] = useState(data.overrideCpuLimit ?? "");
	const save = api.resourceLimitProfile.setOverride.useMutation({
		onSuccess: async () => {
			toast.success("Used from the next deploy");
			await utils.resourceLimitProfile.forService.invalidate();
		},
		onError: (error) => toast.error(error.message),
	});
	return (
		<div className="flex flex-col gap-3">
			<div className="grid gap-4 sm:grid-cols-2">
				<div className="flex flex-col gap-2">
					<Label>Memory limit per container</Label>
					<NumberInputWithSteps
						value={memory}
						onChange={setMemory}
						placeholder="No limit"
						step={MEMORY_STEP_MB}
						converter={memoryConverter}
					/>
				</div>
				<div className="flex flex-col gap-2">
					<Label>CPU limit per container</Label>
					<NumberInputWithSteps
						value={cpu}
						onChange={setCpu}
						placeholder="No limit"
						step={CPU_STEP}
						converter={cpuConverter}
					/>
				</div>
			</div>
			<Button
				type="button"
				size="sm"
				className="self-start"
				isLoading={save.isPending}
				onClick={() =>
					save.mutate({
						id,
						type: "compose",
						enabled: true,
						memoryLimit: memory || null,
						cpuLimit: cpu || null,
					})
				}
			>
				Save limits
			</Button>
		</div>
	);
};

const describe = (data: ServiceLimits) => {
	const caps = [
		showMemory(data.limits?.memoryLimit),
		showCpu(data.limits?.cpuLimit),
	].filter(Boolean);
	if (data.resourceLimitsOverride) {
		return "This service is allowed to go past the server's limits.";
	}
	return caps.length
		? `At most ${caps.join(" and ")}. Higher values are capped on deploy.`
		: "It sets no limit for this kind of service.";
};

/** Says which server limits apply to a service, and lets an admin lift them. */
export const ServiceLimitNote = ({ id, type }: Props) => {
	const utils = api.useUtils();
	const { data } = api.resourceLimitProfile.forService.useQuery(
		{ id, type },
		{ enabled: !!id },
	);
	const toggle = api.resourceLimitProfile.setOverride.useMutation({
		onSuccess: () => utils.resourceLimitProfile.forService.invalidate(),
		onError: (error) => toast.error(error.message),
	});
	if (!data || (!data.profileName && !data.resourceLimitsOverride)) return null;
	const switchId = `limit-override-${id}`;
	return (
		<div className="flex flex-col gap-4 rounded-lg bg-muted/40 p-3">
			<div className="flex flex-wrap items-center gap-3">
				<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
					<Gauge className="size-4" aria-hidden />
				</span>
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="text-sm font-medium">
						Server limits: {data.profileName ?? "none"}
					</span>
					<span className="text-xs text-muted-foreground">
						{describe(data)}
					</span>
				</span>
				{data.canOverride && (
					<div className="flex items-center gap-2">
						<Label htmlFor={switchId}>Exception</Label>
						<Switch
							id={switchId}
							checked={data.resourceLimitsOverride}
							disabled={toggle.isPending}
							onCheckedChange={(enabled) =>
								toggle.mutate({ id, type, enabled })
							}
						/>
					</div>
				)}
			</div>
			{type === "compose" &&
				data.canOverride &&
				data.resourceLimitsOverride && <ComposeCaps id={id} data={data} />}
		</div>
	);
};

/** The same note as its own tile, only there when a limit applies. */
export const ComposeLimitTile = ({ composeId }: { composeId: string }) => {
	const { data } = api.resourceLimitProfile.forService.useQuery({
		id: composeId,
		type: "compose",
	});
	if (!data || (!data.profileName && !data.resourceLimitsOverride)) return null;
	return (
		<Tile
			span={12}
			title="Resources"
			description="Memory and CPU limits this server puts on the containers."
		>
			<ServiceLimitNote id={composeId} type="compose" />
		</Tile>
	);
};
