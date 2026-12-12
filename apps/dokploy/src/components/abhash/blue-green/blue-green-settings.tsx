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
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { api } from "~/utils/api";

type Strategy = "rolling" | "blue_green" | "canary";

type Draft = {
	strategy: Strategy;
	healthPath: string;
	healthTimeoutSeconds: number;
	askBeforeSwitch: boolean;
	keepMinutes: number;
	canarySteps: string;
	canaryStepMinutes: number;
	canarySticky: boolean;
	canaryMaxErrorPercent: number;
	canaryErrorRatio: number;
	canaryLatencyRatio: number;
	canaryMinRequests: number;
	canaryHold: boolean;
	releaseCommand: string;
	releaseTimeoutSeconds: number;
	drainSeconds: number;
};

const DEFAULTS: Draft = {
	strategy: "rolling",
	healthPath: "/",
	healthTimeoutSeconds: 180,
	askBeforeSwitch: false,
	keepMinutes: 10,
	canarySteps: "5, 25, 50, 100",
	canaryStepMinutes: 3,
	canarySticky: false,
	canaryMaxErrorPercent: 1,
	canaryErrorRatio: 2,
	canaryLatencyRatio: 1.5,
	canaryMinRequests: 20,
	canaryHold: false,
	releaseCommand: "",
	releaseTimeoutSeconds: 600,
	drainSeconds: 30,
};

const STRATEGY: Record<
	Strategy,
	{ label: string; badge: "secondary" | "default"; description: string }
> = {
	rolling: {
		label: "Rolling",
		badge: "secondary",
		description:
			"Swarm replaces the app's tasks with the new version in place. Nothing extra runs.",
	},
	blue_green: {
		label: "Blue-green",
		badge: "default",
		description:
			"The new version starts next to the old one, gets checked, then takes all traffic at once. The old one stays up so you can switch back in one click.",
	},
	canary: {
		label: "Canary",
		badge: "default",
		description:
			"The new version starts next to the old one and takes a growing share of traffic. Each step compares its errors and latency with the live copy and rolls back on its own when they're worse.",
	},
};

const parseSteps = (value: string) =>
	value
		.split(/[\s,]+/)
		.map((part) => Number(part.replace("%", "")))
		.filter((n) => Number.isFinite(n) && n >= 1 && n <= 100);

const numberInput =
	(draft: Draft, setDraft: (d: Draft) => void, key: keyof Draft) =>
	(event: React.ChangeEvent<HTMLInputElement>) =>
		setDraft({ ...draft, [key]: Number(event.target.value) });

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
			strategy: settings.strategy,
			healthPath: settings.healthPath,
			healthTimeoutSeconds: settings.healthTimeoutSeconds,
			askBeforeSwitch: settings.askBeforeSwitch,
			keepMinutes: settings.keepMinutes,
			canarySteps: settings.canarySteps.join(", "),
			canaryStepMinutes: settings.canaryStepMinutes,
			canarySticky: settings.canarySticky,
			canaryMaxErrorPercent: settings.canaryMaxErrorPercent,
			canaryErrorRatio: settings.canaryErrorRatio,
			canaryLatencyRatio: settings.canaryLatencyRatio,
			canaryMinRequests: settings.canaryMinRequests,
			canaryHold: settings.canaryLowTraffic === "hold",
			releaseCommand: settings.releaseCommand,
			releaseTimeoutSeconds: settings.releaseTimeoutSeconds,
			drainSeconds: settings.drainSeconds,
		});
	}, [settings]);

	const save = api.blueGreen.save.useMutation({
		onError: (error) => toast.error(error.message),
	});

	const checks = data?.checks;
	const blocked = (checks?.blockers.length ?? 0) > 0;
	const running =
		!!data?.run &&
		[
			"starting",
			"checking",
			"waiting",
			"canary",
			"switched",
			"finishing",
		].includes(data.run.phase);
	const twoCopies = draft.strategy !== "rolling";
	const steps = parseSteps(draft.canarySteps);

	const submit = async () => {
		if (draft.strategy === "canary" && steps.length === 0) {
			toast.error("Add at least one step, like 5, 25, 50, 100");
			return;
		}
		const { canarySteps: _steps, canaryHold, ...rest } = draft;
		await save
			.mutateAsync({
				applicationId,
				...rest,
				canarySteps: steps.length > 0 ? steps : [5, 25, 50, 100],
				canaryLowTraffic: canaryHold ? "hold" : "continue",
				releaseCommand: draft.releaseCommand.trim() || null,
			})
			.then(async () => {
				toast.success(
					draft.strategy === settings?.strategy
						? "Deploy settings saved"
						: `${STRATEGY[draft.strategy].label} from the next deploy on`,
				);
				await utils.blueGreen.status.invalidate({ applicationId });
			})
			.catch(() => undefined);
	};

	const grace = settings?.stopGracePeriodSeconds;

	return (
		<Card span={12}>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					Deploy strategy
					{settings && (
						<Badge variant={STRATEGY[settings.strategy].badge}>
							{STRATEGY[settings.strategy].label}
						</Badge>
					)}
				</CardTitle>
				<CardDescription>
					How a deploy moves traffic to the new version, and what runs before it
					does.
				</CardDescription>
				<CardAction>
					{data && (
						<Tabs
							value={draft.strategy}
							onValueChange={(value) =>
								setDraft({ ...draft, strategy: value as Strategy })
							}
						>
							<TabsList variant="segmented" aria-label="Deploy strategy">
								{(Object.keys(STRATEGY) as Strategy[]).map((key) => (
									<TabsTrigger
										key={key}
										value={key}
										disabled={
											(running && key !== settings?.strategy) ||
											(key !== "rolling" && blocked)
										}
									>
										{STRATEGY[key].label}
									</TabsTrigger>
								))}
							</TabsList>
						</Tabs>
					)}
				</CardAction>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{data ? (
					<>
						<p className="text-[13px] text-muted-foreground">
							{STRATEGY[draft.strategy].description}
							{running &&
								" A deploy is moving traffic right now, so the strategy can change once it ends."}
						</p>
						<div className="grid gap-6 lg:grid-cols-2">
							<section className="flex flex-col gap-3">
								<h3 className="text-sm font-medium">
									{twoCopies ? "Checks and traffic" : "Before traffic moves"}
								</h3>
								{twoCopies ? (
									<>
										<div className="grid gap-3 sm:grid-cols-2">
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
														setDraft({
															...draft,
															healthPath: event.target.value,
														})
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
													onChange={numberInput(
														draft,
														setDraft,
														"healthTimeoutSeconds",
													)}
												/>
											</Field>
										</div>
										{draft.strategy === "blue_green" ? (
											<>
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
														onChange={numberInput(
															draft,
															setDraft,
															"keepMinutes",
														)}
													/>
												</Field>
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
											</>
										) : (
											<>
												<div className="grid gap-3 sm:grid-cols-2">
													<Field
														id="canary-steps"
														label="Steps (% on the new copy)"
														hint={`${steps.length > 0 ? steps.join(" → ") : "-"}${steps.at(-1) === 100 ? "" : " → 100"}`}
													>
														<Input
															id="canary-steps"
															value={draft.canarySteps}
															placeholder="5, 25, 50, 100"
															onChange={(event) =>
																setDraft({
																	...draft,
																	canarySteps: event.target.value,
																})
															}
														/>
													</Field>
													<Field
														id="canary-minutes"
														label="Minutes per step"
														hint="Checked every 15 s: a failing copy rolls back early, a passing one waits out the step"
													>
														<Input
															id="canary-minutes"
															type="number"
															min={1}
															max={120}
															value={draft.canaryStepMinutes}
															onChange={numberInput(
																draft,
																setDraft,
																"canaryStepMinutes",
															)}
														/>
													</Field>
												</div>
												<div className="grid gap-3 sm:grid-cols-4">
													<Field id="canary-err" label="Max 5xx (%)">
														<Input
															id="canary-err"
															type="number"
															min={0}
															max={100}
															step={0.1}
															value={draft.canaryMaxErrorPercent}
															onChange={numberInput(
																draft,
																setDraft,
																"canaryMaxErrorPercent",
															)}
														/>
													</Field>
													<Field id="canary-err-ratio" label="5xx vs live (×)">
														<Input
															id="canary-err-ratio"
															type="number"
															min={1}
															max={20}
															step={0.1}
															value={draft.canaryErrorRatio}
															onChange={numberInput(
																draft,
																setDraft,
																"canaryErrorRatio",
															)}
														/>
													</Field>
													<Field id="canary-p95" label="p95 vs live (×)">
														<Input
															id="canary-p95"
															type="number"
															min={1}
															max={20}
															step={0.1}
															value={draft.canaryLatencyRatio}
															onChange={numberInput(
																draft,
																setDraft,
																"canaryLatencyRatio",
															)}
														/>
													</Field>
													<Field id="canary-min" label="Min requests">
														<Input
															id="canary-min"
															type="number"
															min={1}
															value={draft.canaryMinRequests}
															onChange={numberInput(
																draft,
																setDraft,
																"canaryMinRequests",
															)}
														/>
													</Field>
												</div>
												<span className="text-xs text-muted-foreground">
													A step fails when the new copy's 5xx rate is above the
													larger of the two limits, or its p95 is slower than
													the live copy's by that factor.
												</span>
												<SettingRow
													htmlFor="canary-hold"
													label="Hold on low traffic"
													description="With fewer requests than the minimum, wait at this step instead of moving on."
													className="border-t border-border/60 pb-0"
													control={
														<Switch
															id="canary-hold"
															checked={draft.canaryHold}
															onCheckedChange={(canaryHold) =>
																setDraft({ ...draft, canaryHold })
															}
														/>
													}
												/>
												<SettingRow
													htmlFor="canary-sticky"
													label="Sticky sessions"
													description="A cookie keeps each visitor on the copy they first reached."
													className="border-t border-border/60 pb-0"
													control={
														<Switch
															id="canary-sticky"
															checked={draft.canarySticky}
															onCheckedChange={(canarySticky) =>
																setDraft({ ...draft, canarySticky })
															}
														/>
													}
												/>
											</>
										)}
									</>
								) : (
									<p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-[13px] text-muted-foreground">
										Pick Blue-green or Canary to keep the old version serving
										until the new one has proved itself. Rolling still runs the
										release command and drains stopped tasks.
									</p>
								)}
							</section>
							<section className="flex flex-col gap-3">
								<h3 className="text-sm font-medium">Release and draining</h3>
								<Field
									id="release-command"
									label="Release command"
									hint="Runs once with the new image, the app's env and networks, before any traffic moves. A failure stops the deploy."
								>
									<Input
										id="release-command"
										value={draft.releaseCommand}
										placeholder="npm run migrate"
										className="font-mono text-[13px]"
										onChange={(event) =>
											setDraft({ ...draft, releaseCommand: event.target.value })
										}
									/>
								</Field>
								<div className="grid gap-3 sm:grid-cols-2">
									<Field
										id="release-timeout"
										label="Release timeout (s)"
										hint="Then the deploy stops"
									>
										<Input
											id="release-timeout"
											type="number"
											min={10}
											max={7200}
											value={draft.releaseTimeoutSeconds}
											onChange={numberInput(
												draft,
												setDraft,
												"releaseTimeoutSeconds",
											)}
										/>
									</Field>
									<Field
										id="drain"
										label="Drain time (s)"
										hint="Wait after traffic leaves a copy, before removing it"
									>
										<Input
											id="drain"
											type="number"
											min={0}
											max={600}
											value={draft.drainSeconds}
											disabled={!twoCopies}
											onChange={numberInput(draft, setDraft, "drainSeconds")}
										/>
									</Field>
								</div>
								<div className="flex items-start gap-2 rounded-lg bg-muted/40 px-3 py-2.5 text-[13px]">
									<Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
									<span className="text-muted-foreground">
										{grace == null
											? "Stopping tasks get 30 s to finish their requests. Set your own stop grace period under Swarm settings."
											: `Stopping tasks get ${grace} s to finish their requests, from the app's Swarm settings.`}
									</span>
								</div>
								{draft.strategy === "canary" && data.requestLog === false && (
									<div className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-3 py-2.5 text-[13px]">
										<CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" />
										<span>
											Request logs are off, so steps can't be checked and count
											as low traffic. Turn on Requests under Web server
											settings.
										</span>
									</div>
								)}
							</section>
						</div>
						{twoCopies && (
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
						)}
					</>
				) : (
					<LinesSkeleton lines={6} />
				)}
			</CardContent>
			<CardFooter className="justify-end">
				<Button
					size="sm"
					disabled={!data || (twoCopies && blocked)}
					isLoading={save.isPending}
					onClick={submit}
				>
					Save
				</Button>
			</CardFooter>
		</Card>
	);
};
