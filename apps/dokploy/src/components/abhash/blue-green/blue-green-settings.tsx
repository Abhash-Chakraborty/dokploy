import { CircleAlert, CircleCheck, Info, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { LinesSkeleton } from "~/components/dashboard/shared/service-skeletons";
import { SettingRow } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

type Draft = {
	healthPath: string;
	healthTimeoutSeconds: number;
	askBeforeSwitch: boolean;
	keepMinutes: number;
};

const DEFAULTS: Draft = {
	healthPath: "/",
	healthTimeoutSeconds: 180,
	askBeforeSwitch: false,
	keepMinutes: 10,
};

function Field({
	id,
	label,
	hint,
	children,
}: {
	id: string;
	label: string;
	hint?: string;
	children: React.ReactNode;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			<Label htmlFor={id} className="text-[13px]">
				{label}
			</Label>
			{children}
			{hint && <span className="text-xs text-muted-foreground">{hint}</span>}
		</div>
	);
}

export const BlueGreenSettings = ({
	applicationId,
}: {
	applicationId: string;
}) => {
	const utils = api.useUtils();
	const { data, refetch } = api.blueGreen.status.useQuery(
		{ applicationId },
		{ enabled: !!applicationId },
	);
	// Domains, ports and health checks are edited elsewhere on this page and
	// only refresh application.one, so follow it to re-run the checks.
	const { dataUpdatedAt } = api.application.one.useQuery({ applicationId });
	const lastUpdatedAt = useRef(dataUpdatedAt);
	useEffect(() => {
		if (dataUpdatedAt === lastUpdatedAt.current) return;
		lastUpdatedAt.current = dataUpdatedAt;
		refetch();
	}, [dataUpdatedAt, refetch]);
	const [draft, setDraft] = useState<Draft>(DEFAULTS);
	const settings = data?.settings;
	useEffect(() => {
		if (!settings) return;
		setDraft({
			healthPath: settings.healthPath,
			healthTimeoutSeconds: settings.healthTimeoutSeconds,
			askBeforeSwitch: settings.askBeforeSwitch,
			keepMinutes: settings.keepMinutes,
		});
	}, [settings]);

	const save = api.blueGreen.save.useMutation({
		onError: (error) => toast.error(error.message),
	});

	const submit = async (enabled: boolean, next: Draft = draft) => {
		await save
			.mutateAsync({ applicationId, enabled, ...next })
			.then(async () => {
				toast.success(
					enabled === settings?.enabled
						? "Blue-green options saved"
						: enabled
							? "Blue-green deploys on. The next deploy starts a second copy."
							: "Blue-green deploys off. Deploys update the app in place again.",
				);
				await utils.blueGreen.status.invalidate({ applicationId });
			})
			.catch(() => undefined);
	};

	const checks = data?.checks;
	const blocked = (checks?.blockers.length ?? 0) > 0;
	const running =
		data?.run &&
		["starting", "checking", "waiting", "switched", "finishing"].includes(
			data.run.phase,
		);

	return (
		<Card span={6}>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					Blue-green deploys
					{data &&
						(settings?.enabled ? (
							<Badge>Enabled</Badge>
						) : (
							<Badge variant="secondary">Disabled</Badge>
						))}
				</CardTitle>
				<CardDescription>
					Each deploy starts the new version next to the old one, checks it,
					then moves traffic over. The old version stays up for a while so you
					can switch back in one click.
				</CardDescription>
				<CardAction>
					{data &&
						(settings?.enabled ? (
							<Button
								variant="secondary"
								isLoading={save.isPending}
								disabled={!!running}
								onClick={() => submit(false)}
							>
								Disable
							</Button>
						) : (
							<Button
								isLoading={save.isPending}
								disabled={blocked}
								onClick={() => submit(true)}
							>
								Enable
							</Button>
						))}
				</CardAction>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{data ? (
					<>
						<div className="grid gap-3 sm:grid-cols-3">
							<Field
								id="bg-path"
								label="Health path"
								hint={
									checks?.usesHealthCheck
										? "Not used: the app's Swarm health check decides"
										: `Probed on port ${checks?.probePort ?? "-"}`
								}
							>
								<Input
									id="bg-path"
									value={draft.healthPath}
									disabled={checks?.usesHealthCheck}
									onChange={(event) =>
										setDraft({ ...draft, healthPath: event.target.value })
									}
								/>
							</Field>
							<Field
								id="bg-timeout"
								label="Health timeout (s)"
								hint="Then the new copy is removed"
							>
								<Input
									id="bg-timeout"
									type="number"
									min={30}
									max={1800}
									value={draft.healthTimeoutSeconds}
									onChange={(event) =>
										setDraft({
											...draft,
											healthTimeoutSeconds: Number(event.target.value),
										})
									}
								/>
							</Field>
							<Field
								id="bg-keep"
								label="Keep the old version for (min)"
								hint="0 finishes right after the switch"
							>
								<Input
									id="bg-keep"
									type="number"
									min={0}
									max={1440}
									value={draft.keepMinutes}
									onChange={(event) =>
										setDraft({
											...draft,
											keepMinutes: Number(event.target.value),
										})
									}
								/>
							</Field>
						</div>
						<SettingRow
							htmlFor="bg-ask"
							label="Ask before switching"
							description="The new copy waits on a preview address until you press Switch on the app page."
							className="border-t border-border/60 pb-0"
							control={
								<Switch
									id="bg-ask"
									checked={draft.askBeforeSwitch}
									onCheckedChange={(askBeforeSwitch) =>
										setDraft({ ...draft, askBeforeSwitch })
									}
								/>
							}
						/>
						<ul className="flex flex-col gap-2 border-t border-border/60 pt-4">
							{checks?.blockers.map((message) => (
								<li key={message} className="flex items-start gap-2 text-sm">
									<XCircle className="mt-0.5 size-4 shrink-0 text-red-500" />
									<span>{message}</span>
								</li>
							))}
							{checks && checks.blockers.length === 0 && (
								<li className="flex items-start gap-2 text-sm">
									<CircleCheck className="mt-0.5 size-4 shrink-0 text-green-500" />
									<span className="text-muted-foreground">
										This app can run two copies side by side.
									</span>
								</li>
							)}
							{checks?.warnings.map((message) => (
								<li key={message} className="flex items-start gap-2 text-sm">
									<CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" />
									<span className="text-muted-foreground">{message}</span>
								</li>
							))}
							{checks?.notes.map((message) => (
								<li key={message} className="flex items-start gap-2 text-sm">
									<Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
									<span className="text-muted-foreground">{message}</span>
								</li>
							))}
						</ul>
					</>
				) : (
					<LinesSkeleton lines={4} />
				)}
			</CardContent>
			<CardFooter className="justify-end">
				<Button
					size="sm"
					variant="outline"
					disabled={!data}
					isLoading={save.isPending}
					onClick={() => submit(settings?.enabled ?? false)}
				>
					Save options
				</Button>
			</CardFooter>
		</Card>
	);
};
