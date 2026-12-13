import {
	NOTIFY_EVENT_GROUPS,
	NOTIFY_EVENTS,
	type NotifyEventGroup,
} from "@dokploy/server/services/abhash/notifications/catalog";
import {
	DatabaseBackup,
	KeyRound,
	LockKeyhole,
	type LucideIcon,
	Rocket,
	Search,
	Server,
	ShieldAlert,
	Workflow,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Highlight } from "~/components/abhash/network/network-shared";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";

export const GROUP_LOOK: Record<
	NotifyEventGroup,
	{ icon: LucideIcon; tint: string }
> = {
	deploys: {
		icon: Rocket,
		tint: "bg-sky-500/10 text-sky-600 dark:text-sky-400",
	},
	backups: {
		icon: DatabaseBackup,
		tint: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
	},
	servers: {
		icon: Server,
		tint: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
	},
	security: {
		icon: ShieldAlert,
		tint: "bg-orange-500/10 text-orange-600 dark:text-orange-400",
	},
	access: {
		icon: KeyRound,
		tint: "bg-violet-500/10 text-violet-600 dark:text-violet-400",
	},
	ci: {
		icon: Workflow,
		tint: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400",
	},
	vault: {
		icon: LockKeyhole,
		tint: "bg-teal-500/10 text-teal-600 dark:text-teal-400",
	},
};

const LABEL_BY_KEY = new Map<string, string>(
	NOTIFY_EVENTS.map((event) => [event.key, event.label]),
);

/** "Build failed, Leaked key and 3 more", for lists of picked events. */
export const describeEvents = (keys: string[], shown = 3) => {
	const labels = keys.map((key) => LABEL_BY_KEY.get(key) ?? key);
	if (labels.length === 0) return "No events";
	if (labels.length <= shown) return labels.join(", ");
	return `${labels.slice(0, shown).join(", ")} and ${labels.length - shown} more`;
};

type Props = {
	value: string[];
	onChange: (keys: string[]) => void;
	className?: string;
};

/** Every event Dokploy can send, grouped by area, with search and select-all per group. */
export const EventPicker = ({ value, onChange, className }: Props) => {
	const id = useId();
	const [query, setQuery] = useState("");
	const selected = useMemo(() => new Set(value), [value]);
	const needle = query.trim().toLowerCase();

	const groups = useMemo(
		() =>
			NOTIFY_EVENT_GROUPS.map((group) => ({
				...group,
				all: NOTIFY_EVENTS.filter((event) => event.group === group.key),
				shown: NOTIFY_EVENTS.filter(
					(event) =>
						event.group === group.key &&
						(!needle ||
							event.label.toLowerCase().includes(needle) ||
							event.description.toLowerCase().includes(needle) ||
							group.label.toLowerCase().includes(needle)),
				),
			})).filter((group) => group.shown.length > 0),
		[needle],
	);

	const toggle = (keys: string[], on: boolean) => {
		const next = new Set(selected);
		for (const key of keys) {
			if (on) next.add(key);
			else next.delete(key);
		}
		onChange(NOTIFY_EVENTS.map((e) => e.key).filter((key) => next.has(key)));
	};

	return (
		<div className={cn("flex flex-col gap-3", className)}>
			<div className="flex flex-wrap items-center gap-3">
				<div className="relative min-w-56 flex-1">
					<Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
					<Input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Escape" && query) {
								event.stopPropagation();
								setQuery("");
							}
						}}
						placeholder="Search events"
						aria-label="Search events"
						className="pl-8"
					/>
				</div>
				<span className="text-sm tabular-nums text-muted-foreground">
					{value.length} of {NOTIFY_EVENTS.length} on
				</span>
			</div>
			{groups.length === 0 ? (
				<div className="flex flex-col items-center gap-1 rounded-xl border border-dashed px-4 py-8 text-center">
					<Search className="size-5 text-muted-foreground" />
					<p className="text-sm font-medium">No event matches "{query}"</p>
					<p className="text-sm text-muted-foreground">
						Try a word like deploy, backup, firewall or login.
					</p>
				</div>
			) : (
				<div className="grid gap-3 md:grid-cols-2">
					{groups.map((group) => {
						const look = GROUP_LOOK[group.key];
						const Icon = look.icon;
						const keys = group.shown.map((event) => event.key);
						const on = keys.filter((key) => selected.has(key)).length;
						const allId = `${id}-${group.key}-all`;
						return (
							<section
								key={group.key}
								className="flex flex-col rounded-xl border bg-card/50 transition-shadow hover:shadow-sm"
							>
								<div className="flex items-center gap-2.5 border-b px-3 py-2.5">
									<span
										className={cn(
											"flex size-7 shrink-0 items-center justify-center rounded-lg",
											look.tint,
										)}
									>
										<Icon className="size-4" />
									</span>
									<span className="flex-1 text-sm font-medium">
										<Highlight text={group.label} query={query.trim()} />
									</span>
									<span className="text-xs tabular-nums text-muted-foreground">
										{on}/{keys.length}
									</span>
									<Checkbox
										id={allId}
										aria-label={`All ${group.label.toLowerCase()} events`}
										checked={
											on === keys.length
												? true
												: on > 0
													? "indeterminate"
													: false
										}
										onCheckedChange={(checked) =>
											toggle(keys, checked === true)
										}
									/>
								</div>
								<div className="flex flex-col py-1">
									{group.shown.map((event) => {
										const rowId = `${id}-${event.key}`;
										return (
											<label
												key={event.key}
												htmlFor={rowId}
												className="flex cursor-pointer items-start gap-3 px-3 py-2 transition-colors duration-100 hover:bg-muted/50 focus-within:bg-muted/50"
											>
												<Checkbox
													id={rowId}
													className="mt-0.5"
													checked={selected.has(event.key)}
													onCheckedChange={(checked) =>
														toggle([event.key], checked === true)
													}
												/>
												<span className="flex min-w-0 flex-col gap-0.5">
													<span className="text-sm leading-tight">
														<Highlight
															text={event.label}
															query={query.trim()}
														/>
													</span>
													<span className="text-xs text-muted-foreground">
														<Highlight
															text={event.description}
															query={query.trim()}
														/>
													</span>
												</span>
											</label>
										);
									})}
								</div>
							</section>
						);
					})}
				</div>
			)}
		</div>
	);
};
