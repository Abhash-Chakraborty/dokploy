import { Check } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import type { TileSpan } from "~/components/shared/layout";
import { useShowAfter } from "~/components/shared/skeletons";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";

type Settings = { enabled: boolean; path: string; settleMs: number };

const PATH_PATTERN = /^\/\S*$/;

export function PreviewSettings({
	serviceId,
	span = 6,
}: {
	serviceId: string;
	span?: TileSpan;
}) {
	const utils = api.useUtils();
	const { data, isPending } = api.previews.settings.useQuery({ serviceId });
	const [path, setPath] = useState("/");
	const [settle, setSettle] = useState("1.5");
	const [savedAt, setSavedAt] = useState(0);
	const loaded = useRef(false);
	const ids = { enabled: useId(), path: useId(), settle: useId() };

	useEffect(() => {
		if (!data || loaded.current) return;
		loaded.current = true;
		setPath(data.path);
		setSettle(String(data.settleMs / 1000));
	}, [data]);

	useEffect(() => {
		if (!savedAt) return;
		const timer = setTimeout(() => setSavedAt(0), 2000);
		return () => clearTimeout(timer);
	}, [savedAt]);

	const update = api.previews.updateSettings.useMutation({
		onMutate: ({ serviceId: _, ...next }) => {
			const previous = utils.previews.settings.getData({ serviceId });
			utils.previews.settings.setData({ serviceId }, next);
			return { previous };
		},
		onSuccess: (next) => {
			utils.previews.settings.setData({ serviceId }, next);
			setSavedAt(Date.now());
		},
		onError: (error, _input, context) => {
			if (context?.previous) {
				utils.previews.settings.setData({ serviceId }, context.previous);
			}
			toast.error(error.message);
		},
	});

	if (isPending) return <PreviewSettingsSkeleton span={span} />;
	if (!data) return null;

	const save = (patch: Partial<Settings>) => {
		const next = { ...data, ...patch };
		if (
			next.enabled === data.enabled &&
			next.path === data.path &&
			next.settleMs === data.settleMs
		) {
			return;
		}
		update.mutate({ serviceId, ...next });
	};

	const pathError = PATH_PATTERN.test(path.trim())
		? null
		: "Start with / and leave out spaces";
	const settleSeconds = Number(settle);
	const settleError =
		settle.trim() !== "" &&
		Number.isFinite(settleSeconds) &&
		settleSeconds >= 0 &&
		settleSeconds <= 15
			? null
			: "Between 0 and 15 seconds";

	const commitPath = () => {
		if (!pathError) save({ path: path.trim() });
	};
	const commitSettle = () => {
		if (!settleError) save({ settleMs: Math.round(settleSeconds * 1000) });
	};

	const row =
		"flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-border/60 py-3 last:border-b-0";
	const off = !data.enabled;

	return (
		<Card id="preview-settings" span={span} className="scroll-mt-4">
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					Previews
					<span
						aria-live="polite"
						className={cn(
							"inline-flex items-center gap-1 text-xs font-normal text-status-running transition-opacity duration-160 motion-reduce:transition-none",
							savedAt ? "opacity-100" : "opacity-0",
						)}
					>
						{savedAt ? (
							<>
								<Check className="size-3.5" aria-hidden />
								Saved
							</>
						) : null}
					</span>
				</CardTitle>
				<CardDescription>
					After each successful deploy, Dokploy opens the service at desktop and
					phone size and compares it with the previous deploy. It uses a domain
					when there is one, and the container itself when there isn't.
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col">
				<div className={row}>
					<label htmlFor={ids.enabled} className="flex flex-col gap-0.5">
						<span className="text-sm font-medium">
							Take a preview after each deploy
						</span>
						<span className="text-[13px] text-muted-foreground">
							It shows at the top of the General tab.
						</span>
					</label>
					<Switch
						id={ids.enabled}
						checked={data.enabled}
						onCheckedChange={(enabled) => save({ enabled })}
					/>
				</div>
				<div className={cn(row, off && "opacity-60")}>
					<label htmlFor={ids.path} className="flex flex-col gap-0.5">
						<span className="text-sm font-medium">Page</span>
						<span className="text-[13px] text-muted-foreground">
							{off
								? "Used when previews are on."
								: "Path to open, like /pricing."}
						</span>
					</label>
					<div className="flex w-64 flex-col gap-1">
						<Input
							id={ids.path}
							value={path}
							disabled={off}
							spellCheck={false}
							aria-invalid={!!pathError}
							onChange={(event) => setPath(event.target.value)}
							onBlur={commitPath}
							onKeyDown={(event) => {
								if (event.key === "Enter") commitPath();
							}}
							className="font-mono"
						/>
						{pathError && (
							<span className="text-xs text-destructive">{pathError}</span>
						)}
					</div>
				</div>
				<div className={cn(row, off && "opacity-60")}>
					<label htmlFor={ids.settle} className="flex flex-col gap-0.5">
						<span className="text-sm font-medium">Wait after load</span>
						<span className="text-[13px] text-muted-foreground">
							{off
								? "Used when previews are on."
								: "Gives fonts, images and animations time to settle."}
						</span>
					</label>
					<div className="flex w-64 flex-col gap-1">
						<div className="flex items-center gap-2">
							<Input
								id={ids.settle}
								type="number"
								inputMode="decimal"
								min={0}
								max={15}
								step={0.5}
								value={settle}
								disabled={off}
								aria-invalid={!!settleError}
								onChange={(event) => setSettle(event.target.value)}
								onBlur={commitSettle}
								onKeyDown={(event) => {
									if (event.key === "Enter") commitSettle();
								}}
								className="tabular-nums"
							/>
							<span className="text-[13px] text-muted-foreground">seconds</span>
						</div>
						{settleError && (
							<span className="text-xs text-destructive">{settleError}</span>
						)}
					</div>
				</div>
			</CardContent>
		</Card>
	);
}

function PreviewSettingsSkeleton({ span }: { span: TileSpan }) {
	const show = useShowAfter();
	return (
		<Card span={span}>
			<CardHeader>
				<CardTitle>Previews</CardTitle>
			</CardHeader>
			<CardContent className="flex flex-col">
				{show ? (
					<div role="status" aria-label="Loading" className="flex flex-col">
						{Array.from({ length: 3 }, (_, row) => (
							<div
								key={row}
								className="flex items-center justify-between gap-6 border-b border-border/60 py-3 last:border-b-0"
							>
								<div className="flex flex-col gap-1.5">
									<Skeleton className="h-3.5 w-40" />
									<Skeleton className="h-3 w-56 opacity-70" />
								</div>
								<Skeleton className={row === 0 ? "h-5 w-9" : "h-9 w-40"} />
							</div>
						))}
					</div>
				) : (
					<div aria-busy className="min-h-40" />
				)}
			</CardContent>
		</Card>
	);
}
