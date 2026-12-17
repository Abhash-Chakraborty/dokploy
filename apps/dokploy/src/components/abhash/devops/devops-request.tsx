import { useRouterState } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import { Clock, Lock, ShieldCheck } from "lucide-react";
import { Slot } from "radix-ui";
import {
	type ReactNode,
	useEffect,
	useId,
	useState,
	useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { EmptyState } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import {
	askForDevopsAccess,
	closeDevopsAsk,
	currentDevopsAsk,
	type DevopsAreaKey,
	subscribeDevopsAsk,
} from "~/lib/devops-access";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";

export type Area = DevopsAreaKey;

export const DURATIONS = [
	{ minutes: 30, label: "30 minutes" },
	{ minutes: 60, label: "1 hour" },
	{ minutes: 240, label: "4 hours" },
	{ minutes: 1440, label: "1 day" },
];
export const FOREVER = "forever";

export const AreaPicker = ({
	value,
	onChange,
}: {
	value: Area[];
	onChange: (areas: Area[]) => void;
}) => {
	const { data: areas } = api.devops.areas.useQuery();
	const prefix = useId();
	return (
		<div className="flex flex-col gap-2">
			{areas?.map((area) => (
				<div key={area.key} className="flex items-start gap-3">
					<Checkbox
						id={`${prefix}-${area.key}`}
						className="mt-0.5"
						checked={value.includes(area.key)}
						onCheckedChange={(on) =>
							onChange(
								on
									? [...value, area.key]
									: value.filter((key) => key !== area.key),
							)
						}
					/>
					<label
						htmlFor={`${prefix}-${area.key}`}
						className="flex flex-col gap-0.5"
					>
						<span className="text-sm font-medium">{area.label}</span>
						<span className="text-[13px] text-muted-foreground">
							{area.description}
						</span>
					</label>
				</div>
			))}
		</div>
	);
};

export const DurationSelect = ({
	value,
	onChange,
	allowForever = false,
}: {
	value: string;
	onChange: (value: string) => void;
	allowForever?: boolean;
}) => (
	<Select value={value} onValueChange={onChange}>
		<SelectTrigger className="w-44">
			<SelectValue />
		</SelectTrigger>
		<SelectContent>
			{DURATIONS.map((d) => (
				<SelectItem key={d.minutes} value={String(d.minutes)}>
					{d.label}
				</SelectItem>
			))}
			{allowForever && (
				<SelectItem value={FOREVER}>Until removed (DevOps mark)</SelectItem>
			)}
		</SelectContent>
	</Select>
);

export const useAreaLabels = () => {
	const { data: areas } = api.devops.areas.useQuery();
	return (keys: Area[]) =>
		keys
			.map((key) => areas?.find((a) => a.key === key)?.label ?? key)
			.join(", ");
};

/**
 * What the signed-in person may use. Until it has loaded everything counts
 * as allowed, so buttons don't flash locked for the owner; the API still
 * refuses, and the dialog explains.
 */
export const useDevopsAccess = () => {
	const { data } = api.devops.mine.useQuery(undefined, {
		staleTime: 30_000,
		refetchOnWindowFocus: true,
	});
	return {
		loaded: !!data,
		owner: data?.owner ?? false,
		has: (area: Area) => !data || data.areas.includes(area),
		waiting: (area: Area) =>
			data?.history.find(
				(r) => r.status === "pending" && r.areas.includes(area),
			) ?? null,
	};
};

/**
 * The form to ask the owner for access. Used in the dialog that opens
 * wherever a locked action is tried, and on the DevOps access page.
 */
export const RequestForm = ({
	initialAreas = [],
	onSent,
	footer,
}: {
	initialAreas?: Area[];
	onSent?: () => void;
	footer: (submit: ReactNode) => ReactNode;
}) => {
	const utils = api.useUtils();
	const request = api.devops.request.useMutation();
	const [areas, setAreas] = useState<Area[]>(initialAreas);
	const [minutes, setMinutes] = useState("60");
	const [reason, setReason] = useState("");
	const reasonId = useId();

	const submit = (
		<Button
			disabled={areas.length === 0 || reason.trim().length < 3}
			isLoading={request.isPending}
			onClick={async () => {
				await request
					.mutateAsync({
						areas,
						minutes: Number(minutes),
						reason: reason.trim(),
					})
					.then(async () => {
						toast.success(
							"Request sent. You'll see the answer under the bell.",
						);
						setAreas([]);
						setReason("");
						await utils.devops.mine.invalidate();
						onSent?.();
					})
					.catch((error: { message: string }) => toast.error(error.message));
			}}
		>
			Send request
		</Button>
	);

	return (
		<>
			<AreaPicker value={areas} onChange={setAreas} />
			<div className="flex flex-col gap-1.5">
				<Label>For how long</Label>
				<DurationSelect value={minutes} onChange={setMinutes} />
			</div>
			<div className="flex flex-col gap-1.5">
				<Label htmlFor={reasonId}>Why</Label>
				<Textarea
					id={reasonId}
					value={reason}
					onChange={(e) => setReason(e.target.value)}
					placeholder="GIS worker is stuck on lastos-prod, I want to read its logs on the host."
				/>
			</div>
			{footer(submit)}
		</>
	);
};

/**
 * Opens by itself when the API refuses something for lack of DevOps access,
 * or when someone presses a locked button, so nobody has to find the
 * DevOps access page to ask.
 */
export const DevopsAskDialog = () => {
	const area = useSyncExternalStore(
		subscribeDevopsAsk,
		currentDevopsAsk,
		() => null,
	);
	const { data: session } = api.user.session.useQuery(undefined, {
		enabled: area !== null,
	});
	const access = useDevopsAccess();
	const { data: areas } = api.devops.areas.useQuery(undefined, {
		enabled: area !== null,
	});
	const utils = api.useUtils();

	useEffect(() => {
		if (area) void utils.devops.mine.invalidate();
	}, [area, utils]);

	if (!area || !session) return null;
	const info = areas?.find((a) => a.key === area);
	const label = info?.label ?? "This";
	const waiting = access.waiting(area);
	const hasIt = access.loaded && access.has(area);

	return (
		<Dialog open onOpenChange={(open) => !open && closeDevopsAsk()}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<Lock className="size-4" aria-hidden />
						{label} needs DevOps access
					</DialogTitle>
					<DialogDescription>
						{info?.description} Only the owner and people they approve can use
						it.
					</DialogDescription>
				</DialogHeader>
				{hasIt ? (
					<>
						<p className="text-sm">
							You have this access now. Try again; you may be asked to confirm
							it's you first.
						</p>
						<DialogFooter>
							<Button onClick={closeDevopsAsk}>OK</Button>
						</DialogFooter>
					</>
				) : waiting ? (
					<>
						<div className="flex items-start gap-3 rounded-lg border p-3 text-sm">
							<Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
							<div className="flex flex-col gap-0.5">
								<span className="font-medium">
									Your request is waiting for the owner
								</span>
								<span className="text-muted-foreground">
									Sent{" "}
									{formatDistanceToNow(new Date(waiting.createdAt), {
										addSuffix: true,
									})}
									. The answer shows up under the bell.
								</span>
							</div>
						</div>
						<DialogFooter>
							<Button variant="outline" onClick={closeDevopsAsk}>
								Close
							</Button>
						</DialogFooter>
					</>
				) : (
					<div className="flex flex-col gap-4">
						<RequestForm
							key={area}
							initialAreas={[area]}
							onSent={closeDevopsAsk}
							footer={(submit) => (
								<DialogFooter>
									<Button variant="outline" onClick={closeDevopsAsk}>
										Cancel
									</Button>
									{submit}
								</DialogFooter>
							)}
						/>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
};

/**
 * Wraps a trigger (button, menu item, dialog trigger) that needs an area.
 * Without access it stays visible but dimmed, and pressing it opens the
 * request dialog instead of the action.
 */
export const DevopsGate = ({
	area,
	children,
	className,
}: {
	area: Area;
	children: ReactNode;
	className?: string;
}) => {
	const { has } = useDevopsAccess();
	if (has(area)) return <>{children}</>;
	const stop = (event: {
		preventDefault: () => void;
		stopPropagation: () => void;
	}) => {
		event.preventDefault();
		event.stopPropagation();
	};
	return (
		<Slot.Root
			data-devops-locked=""
			aria-disabled
			title="Needs DevOps access"
			className={cn("opacity-60", className)}
			onPointerDownCapture={stop}
			onClickCapture={(event) => {
				stop(event);
				askForDevopsAccess(area, true);
			}}
		>
			{children}
		</Slot.Root>
	);
};

/** A small lock next to a label, for menu entries and buttons that are locked. */
export const DevopsLockIcon = ({ area }: { area: Area }) => {
	const { has } = useDevopsAccess();
	if (has(area)) return null;
	return (
		<Lock
			className="ml-auto size-3.5 shrink-0 text-muted-foreground"
			aria-label="Needs DevOps access"
		/>
	);
};

/** Replaces a page or panel that can't be used at all without the area. */
export const DevopsLocked = ({
	area,
	children,
}: {
	area: Area;
	children: ReactNode;
}) => {
	const access = useDevopsAccess();
	const labels = useAreaLabels();
	if (access.has(area)) return <>{children}</>;
	const waiting = access.waiting(area);
	return (
		<EmptyState
			icon={Lock}
			title={`${labels([area])} needs DevOps access`}
			description={
				waiting
					? "Your request is waiting for the owner. The answer shows up under the bell."
					: "Only the owner and people they approve can use this. Ask, and you get a notification when they answer."
			}
			action={
				!waiting && (
					<Button onClick={() => askForDevopsAccess(area, true)}>
						<ShieldCheck className="size-4" />
						Ask for access
					</Button>
				)
			}
		/>
	);
};

/**
 * Pages where looking is fine but some changes need an area. Pages missing
 * here still work: whatever is refused opens the request dialog.
 */
const VIEW_ONLY_PAGES: { prefix: string; area: Area }[] = [
	{ prefix: "/dashboard/settings/ansible", area: "shell" },
	{ prefix: "/dashboard/settings/ssh-keys", area: "shell" },
	{ prefix: "/dashboard/settings/firewall", area: "network" },
	{ prefix: "/dashboard/settings/secure-network", area: "network" },
	{ prefix: "/dashboard/settings/security", area: "network" },
	{ prefix: "/dashboard/settings/tunnels", area: "network" },
	{ prefix: "/dashboard/settings/dns", area: "network" },
	{ prefix: "/dashboard/settings/middlewares", area: "network" },
	{ prefix: "/dashboard/traefik", area: "network" },
	{ prefix: "/dashboard/network", area: "network" },
	{ prefix: "/dashboard/networks", area: "platform" },
	{ prefix: "/dashboard/settings/server", area: "platform" },
	{ prefix: "/dashboard/settings/servers", area: "platform" },
	{ prefix: "/dashboard/servers", area: "platform" },
	{ prefix: "/dashboard/settings/recovery", area: "platform" },
	{ prefix: "/dashboard/recovery", area: "platform" },
	{ prefix: "/dashboard/settings/defaults", area: "platform" },
	{ prefix: "/dashboard/settings/engines", area: "platform" },
	{ prefix: "/dashboard/settings/log-drains", area: "platform" },
	{ prefix: "/dashboard/settings/ci-runners", area: "platform" },
	{ prefix: "/dashboard/settings/license", area: "platform" },
	{ prefix: "/dashboard/upkeep", area: "platform" },
	{ prefix: "/dashboard/swarm", area: "platform" },
	{ prefix: "/dashboard/settings/users", area: "access" },
	{ prefix: "/dashboard/settings/authentication", area: "access" },
	{ prefix: "/dashboard/settings/secrets", area: "access" },
];

export const viewOnlyAreaOf = (pathname: string): Area | null =>
	VIEW_ONLY_PAGES.find(
		(p) => pathname === p.prefix || pathname.startsWith(`${p.prefix}/`),
	)?.area ?? null;

/** A line above these pages saying some changes need access, with the way to ask. */
export const DevopsPageBanner = () => {
	const pathname = useRouterState({
		select: (s) => (s.resolvedLocation ?? s.location).pathname,
	});
	const access = useDevopsAccess();
	const labels = useAreaLabels();
	const area = viewOnlyAreaOf(pathname);
	if (!area || !access.loaded || access.has(area)) return null;
	const waiting = access.waiting(area);
	return (
		<div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-dashed px-3 py-2 text-sm">
			<Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
			<span className="min-w-0 flex-1">
				Some changes on this page need DevOps access ({labels([area])}).
				{waiting && (
					<span className="text-muted-foreground">
						{" "}
						Your request is waiting for the owner.
					</span>
				)}
			</span>
			{!waiting && (
				<Button
					size="sm"
					variant="outline"
					onClick={() => askForDevopsAccess(area, true)}
				>
					Ask for access
				</Button>
			)}
		</div>
	);
};
