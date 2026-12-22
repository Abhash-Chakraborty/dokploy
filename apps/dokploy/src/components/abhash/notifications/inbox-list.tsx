import { useRouter } from "@tanstack/react-router";
import { format, isToday, isYesterday } from "date-fns";
import {
	Bell,
	BellOff,
	Check,
	CheckCheck,
	DatabaseBackup,
	HardDrive,
	KeyRound,
	type LucideIcon,
	Rocket,
	Server,
	Shield,
	UserRound,
	Workflow,
	X,
} from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { inboxText, shortAge } from "./inbox-text";

export type InboxItem = RouterOutputs["inbox"]["list"]["items"][number];

const AREAS: [RegExp, LucideIcon, string][] = [
	[/^ci[A-Z]|^workflow/, Workflow, "CI"],
	[/^disk/, HardDrive, "Disk"],
	[/backup|^recovery/i, DatabaseBackup, "Backups"],
	[/^app|^schedule|^container/, Rocket, "Deployments"],
	[/^server|^upkeep|^docker|^dokploy/, Server, "Servers"],
	[/^vault|key|secret/, KeyRound, "Keys and secrets"],
	[/^devops|^member|^external|^user/, UserRound, "Access"],
	[/^security|^firewall|^mesh|two-factor|failed-logins/, Shield, "Security"],
];

const areaOf = (event: string) => {
	const [, Icon, area] = AREAS.find(([pattern]) => pattern.test(event)) ?? [
		null,
		Bell,
		"Other",
	];
	return { Icon, area };
};

const TILE: Record<InboxItem["severity"], string> = {
	info: "bg-muted text-muted-foreground",
	warning: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
	critical: "bg-red-500/15 text-red-700 dark:text-red-300",
};

const SEVERITY_LABEL: Record<InboxItem["severity"], string> = {
	info: "Info",
	warning: "Warning",
	critical: "Critical",
};

const dayOf = (date: Date) =>
	isToday(date)
		? "Today"
		: isYesterday(date)
			? "Yesterday"
			: format(date, "EEEE, d MMM");

export const useInbox = () =>
	api.inbox.list.useQuery(undefined, {
		refetchInterval: 30_000,
		refetchOnWindowFocus: true,
	});

export const InboxSection = ({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) => (
	<section aria-label={title}>
		<h3 className="sticky top-0 z-10 border-b border-foreground/10 bg-popover px-4 py-1.5 text-xs font-medium text-muted-foreground">
			{title}
		</h3>
		<ul className="divide-y divide-foreground/10 border-b border-foreground/10">
			{children}
		</ul>
	</section>
);

const DevopsAnswer = ({ item }: { item: InboxItem }) => {
	const utils = api.useUtils();
	const decide = api.devops.decide.useMutation();
	const answer = async (approve: boolean) => {
		if (!item.ref) return;
		await decide
			.mutateAsync({ id: item.ref, approve })
			.then(async () => {
				toast.success(approve ? "Approved" : "Declined");
				await Promise.all([
					utils.inbox.list.invalidate(),
					utils.devops.list.invalidate(),
				]);
			})
			.catch((error: { message: string }) => toast.error(error.message));
	};
	return (
		<div className="flex gap-2 pr-4 pb-3 pl-15">
			<Button
				size="sm"
				onClick={() => answer(true)}
				isLoading={decide.isPending && decide.variables?.approve === true}
			>
				<Check className="size-3.5" />
				Approve
			</Button>
			<Button
				size="sm"
				variant="outline"
				onClick={() => answer(false)}
				isLoading={decide.isPending && decide.variables?.approve === false}
			>
				<X className="size-3.5" />
				Decline
			</Button>
		</div>
	);
};

const InboxRow = ({
	item,
	onOpen,
	onRead,
}: {
	item: InboxItem;
	onOpen: () => void;
	onRead: () => void;
}) => {
	const { Icon, area } = areaOf(item.event);
	const { kind, subject, details } = inboxText(item);
	const createdAt = new Date(item.createdAt);
	const unread = !item.readAt;
	return (
		<li className={cn("group/item relative", unread && "bg-primary/[0.04]")}>
			<button
				type="button"
				data-inbox-row
				onClick={onOpen}
				className="flex w-full items-start gap-3 px-4 py-3 text-left outline-none transition-colors hover:bg-accent hover:duration-0 focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
			>
				<span
					className={cn(
						"flex size-8 shrink-0 items-center justify-center rounded-lg",
						TILE[item.severity],
						!unread && "opacity-60",
					)}
				>
					<Icon className="size-4" aria-hidden />
					<span className="sr-only">{SEVERITY_LABEL[item.severity]}</span>
				</span>
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="flex items-center gap-2 text-xs text-muted-foreground">
						<span className="truncate">{kind ?? area}</span>
						<time
							dateTime={createdAt.toISOString()}
							title={format(createdAt, "PPpp")}
							className="ml-auto shrink-0 tabular-nums"
						>
							{shortAge(createdAt)}
						</time>
						{unread && (
							<span className="size-2 shrink-0 rounded-full bg-primary">
								<span className="sr-only">Unread</span>
							</span>
						)}
					</span>
					<span
						className={cn(
							"line-clamp-2 text-sm break-words",
							unread ? "font-medium" : "text-muted-foreground",
						)}
						title={item.title}
					>
						{subject}
					</span>
					{details && (
						<span className="line-clamp-2 text-xs break-words text-muted-foreground">
							{details}
						</span>
					)}
				</span>
			</button>
			{unread && !item.waiting && (
				<Button
					variant="outline"
					size="icon-sm"
					aria-label="Mark as read"
					title="Mark as read"
					onClick={onRead}
					className="absolute right-3 bottom-2 opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 pointer-coarse:hidden"
				>
					<Check className="size-3.5" />
				</Button>
			)}
			{item.waiting && <DevopsAnswer item={item} />}
		</li>
	);
};

/** Up and down move between rows, as they did when this was a menu. */
const moveBetweenRows = (event: KeyboardEvent<HTMLDivElement>) => {
	if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
	// Dialogs opened from a row bubble their keys here through React.
	if (!event.currentTarget.contains(event.target as Node)) return;
	const rows = [
		...event.currentTarget.querySelectorAll<HTMLElement>("[data-inbox-row]"),
	];
	if (rows.length === 0) return;
	event.preventDefault();
	const at = rows.indexOf(document.activeElement as HTMLElement);
	const next = event.key === "ArrowDown" ? at + 1 : at - 1;
	rows[Math.min(Math.max(next, 0), rows.length - 1)]?.focus();
};

/**
 * The bell's notifications: failures, security events, and DevOps requests
 * and answers. Opening one marks it read and goes to the page it is about.
 */
export const InboxList = ({
	unreadOnly,
	pinned,
	onNavigate,
}: {
	unreadOnly: boolean;
	/** Shown above the list: invitations that wait for an answer. */
	pinned?: ReactNode;
	onNavigate: () => void;
}) => {
	const router = useRouter();
	const utils = api.useUtils();
	const { data, isPending, isError, refetch } = useInbox();
	const markRead = api.inbox.markRead.useMutation({
		onSuccess: () => utils.inbox.list.invalidate(),
		onError: (error) => toast.error(error.message),
	});
	const items = (data?.items ?? []).filter((i) => !unreadOnly || !i.readAt);
	const days = new Map<string, InboxItem[]>();
	for (const item of items) {
		const day = dayOf(new Date(item.createdAt));
		days.set(day, [...(days.get(day) ?? []), item]);
	}

	return (
		<div
			role="presentation"
			onKeyDown={moveBetweenRows}
			className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
		>
			{pinned}
			{isPending ? (
				<div className="divide-y divide-foreground/10" aria-busy="true">
					{[0, 1, 2, 3].map((row) => (
						<div key={row} className="flex gap-3 px-4 py-3">
							<Skeleton className="size-8 rounded-lg" />
							<div className="flex flex-1 flex-col gap-2">
								<Skeleton className="h-3 w-20" />
								<Skeleton className="h-4 w-4/5" />
								<Skeleton className="h-3 w-3/5" />
							</div>
						</div>
					))}
				</div>
			) : isError ? (
				<div className="flex flex-col items-center gap-3 px-6 py-10 text-center text-sm text-muted-foreground">
					Notifications could not be loaded.
					<Button size="sm" variant="outline" onClick={() => refetch()}>
						Try again
					</Button>
				</div>
			) : items.length === 0 ? (
				!pinned && (
					<div className="flex flex-col items-center gap-1 px-6 py-10 text-center">
						<span className="mb-2 flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
							{unreadOnly ? (
								<CheckCheck className="size-5" />
							) : (
								<BellOff className="size-5" />
							)}
						</span>
						<p className="text-sm font-medium">
							{unreadOnly ? "You're all caught up" : "No notifications yet"}
						</p>
						<p className="text-xs text-muted-foreground">
							{unreadOnly
								? "Everything here has been read."
								: "Failed builds, server alerts and security events show up here."}
						</p>
					</div>
				)
			) : (
				[...days].map(([day, dayItems]) => (
					<InboxSection key={day} title={day}>
						{dayItems.map((item) => (
							<InboxRow
								key={item.id}
								item={item}
								onRead={() => markRead.mutate({ ids: [item.id] })}
								onOpen={() => {
									if (!item.readAt) markRead.mutate({ ids: [item.id] });
									if (item.link) {
										onNavigate();
										router.history.push(item.link);
									}
								}}
							/>
						))}
					</InboxSection>
				))
			)}
		</div>
	);
};
