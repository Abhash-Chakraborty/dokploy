import { formatDistanceToNow } from "date-fns";
import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Bento, EmptyState, Tile } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api, type RouterOutputs } from "~/utils/api";
import {
	type Area,
	AreaPicker,
	DURATIONS,
	DurationSelect,
	FOREVER,
	RequestForm,
	useAreaLabels,
} from "./devops-request";

type Row = RouterOutputs["devops"]["list"][number];

const fail = (error: { message: string }) => toast.error(error.message);

const lengthText = (minutes: number | null) =>
	minutes === null
		? "until removed"
		: (DURATIONS.find((d) => d.minutes === minutes)?.label ??
			`${minutes} minutes`);

const STATUS: Record<
	Row["status"],
	{ label: string; variant: "secondary" | "orange" | "red" | "green" }
> = {
	pending: { label: "Waiting", variant: "orange" },
	active: { label: "Active", variant: "green" },
	denied: { label: "Denied", variant: "red" },
	ended: { label: "Ended", variant: "secondary" },
};

const RequestTile = () => (
	<Tile
		span={6}
		title="Ask for access"
		description="The owner gets a notification and decides. Once approved, you confirm it's you when you start, and it closes by itself when the time is up. You can also ask right where something is locked."
	>
		<RequestForm footer={(submit) => <div>{submit}</div>} />
	</Tile>
);

const MineTile = () => {
	const { data: mine } = api.devops.mine.useQuery();
	const labels = useAreaLabels();
	if (!mine) return null;
	return (
		<Tile
			span={6}
			title="Your access"
			description={
				mine.owner
					? "As the owner you can use every area. Keys and agents still can't, yours included."
					: "What you can use right now. API keys and AI tools never can, whatever you hold."
			}
		>
			{mine.owner ? (
				<p className="text-sm">{labels(mine.areas)}</p>
			) : mine.areas.length === 0 ? (
				<p className="text-sm text-muted-foreground">Nothing right now.</p>
			) : (
				<p className="text-sm">
					{labels(mine.areas)}
					<span className="text-muted-foreground">
						{" · "}
						{mine.until
							? `ends ${formatDistanceToNow(new Date(mine.until), { addSuffix: true })}`
							: "until removed"}
					</span>
				</p>
			)}
			{mine.history.length > 0 && (
				<ul className="divide-y divide-border/70 border-t border-border/70">
					{mine.history.map((row) => (
						<li key={row.id} className="flex items-center gap-3 py-2 text-sm">
							<Badge variant={STATUS[row.status].variant}>
								{STATUS[row.status].label}
							</Badge>
							<span className="min-w-0 flex-1 truncate">
								{labels(row.areas)} · {lengthText(row.minutes)}
							</span>
							<span className="shrink-0 text-xs text-muted-foreground">
								{formatDistanceToNow(new Date(row.createdAt), {
									addSuffix: true,
								})}
							</span>
						</li>
					))}
				</ul>
			)}
		</Tile>
	);
};

const PendingRow = ({ row }: { row: Row }) => {
	const utils = api.useUtils();
	const decide = api.devops.decide.useMutation();
	const labels = useAreaLabels();
	const [minutes, setMinutes] = useState(String(row.minutes ?? 60));
	const run = async (approve: boolean) => {
		await decide
			.mutateAsync({ id: row.id, approve, minutes: Number(minutes) })
			.then(async () => {
				toast.success(approve ? "Approved" : "Denied");
				await utils.devops.list.invalidate();
			})
			.catch(fail);
	};
	return (
		<li className="flex flex-col gap-2 py-3">
			<div className="flex flex-wrap items-center gap-2 text-sm">
				<span className="font-medium">{row.email}</span>
				<span className="text-muted-foreground">
					asks for {labels(row.areas)}
				</span>
			</div>
			{row.reason && <p className="text-[13px]">“{row.reason}”</p>}
			<div className="flex flex-wrap items-center gap-2">
				<DurationSelect value={minutes} onChange={setMinutes} />
				<Button
					size="sm"
					onClick={() => run(true)}
					isLoading={decide.isPending}
				>
					Approve
				</Button>
				<Button
					size="sm"
					variant="ghost"
					onClick={() => run(false)}
					disabled={decide.isPending}
				>
					Deny
				</Button>
			</div>
		</li>
	);
};

const GrantTile = () => {
	const utils = api.useUtils();
	const { data: members } = api.user.all.useQuery();
	const grant = api.devops.grant.useMutation();
	const [userId, setUserId] = useState("");
	const [areas, setAreas] = useState<Area[]>([]);
	const [minutes, setMinutes] = useState("240");
	const people = (members ?? []).filter(
		(m) => m.role !== "owner" && !m.user.email.endsWith("@agents.invalid"),
	);

	return (
		<Tile
			span={6}
			title="Give access"
			description="Without waiting for a request, for example someone on call this weekend. “Until removed” makes them DevOps."
			footer={
				<Button
					disabled={!userId || areas.length === 0}
					isLoading={grant.isPending}
					onClick={async () => {
						await grant
							.mutateAsync({
								userId,
								areas,
								minutes: minutes === FOREVER ? null : Number(minutes),
							})
							.then(async () => {
								toast.success("Access given");
								setAreas([]);
								await utils.devops.list.invalidate();
							})
							.catch(fail);
					}}
				>
					Give access
				</Button>
			}
		>
			<div className="flex flex-col gap-1.5">
				<Label>Person</Label>
				<Select value={userId} onValueChange={setUserId}>
					<SelectTrigger>
						<SelectValue placeholder="Pick a member" />
					</SelectTrigger>
					<SelectContent>
						{people.map((m) => (
							<SelectItem key={m.userId} value={m.userId}>
								{m.user.email}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
			<AreaPicker value={areas} onChange={setAreas} />
			<div className="flex flex-col gap-1.5">
				<Label>For how long</Label>
				<DurationSelect value={minutes} onChange={setMinutes} allowForever />
			</div>
		</Tile>
	);
};

const OwnerTiles = () => {
	const utils = api.useUtils();
	const { data: rows } = api.devops.list.useQuery();
	const end = api.devops.end.useMutation();
	const labels = useAreaLabels();
	const pending = (rows ?? []).filter((r) => r.status === "pending");
	const active = (rows ?? []).filter((r) => r.status === "active");
	const past = (rows ?? []).filter(
		(r) => r.status === "denied" || r.status === "ended",
	);

	return (
		<>
			<Tile
				span={6}
				title="Waiting for you"
				description="Requests for DevOps access. You can shorten the time before approving."
			>
				{pending.length === 0 ? (
					<p className="text-sm text-muted-foreground">No requests.</p>
				) : (
					<ul className="divide-y divide-border/70">
						{pending.map((row) => (
							<PendingRow key={row.id} row={row} />
						))}
					</ul>
				)}
			</Tile>
			<Tile
				span={6}
				title="Has access now"
				description="Besides you. Ending it takes effect on their next action; an open terminal stays open until it closes."
			>
				{active.length === 0 ? (
					<p className="text-sm text-muted-foreground">Only you.</p>
				) : (
					<ul className="divide-y divide-border/70">
						{active.map((row) => (
							<li key={row.id} className="flex items-center gap-3 py-2">
								<div className="flex min-w-0 flex-1 flex-col">
									<span className="truncate text-sm font-medium">
										{row.email}
									</span>
									<span className="truncate text-[13px] text-muted-foreground">
										{labels(row.areas)} ·{" "}
										{row.expiresAt
											? `ends ${formatDistanceToNow(new Date(row.expiresAt), { addSuffix: true })}`
											: "DevOps, until removed"}
									</span>
								</div>
								<Button
									size="sm"
									variant="ghost"
									onClick={async () => {
										await end
											.mutateAsync({ id: row.id })
											.then(() => utils.devops.list.invalidate())
											.catch(fail);
									}}
								>
									End
								</Button>
							</li>
						))}
					</ul>
				)}
			</Tile>
			<GrantTile />
			<Tile span={6} title="History" description="The last 100 entries.">
				{past.length === 0 ? (
					<p className="text-sm text-muted-foreground">Nothing yet.</p>
				) : (
					<ul className="divide-y divide-border/70">
						{past.map((row) => (
							<li key={row.id} className="flex items-center gap-3 py-2 text-sm">
								<Badge variant={STATUS[row.status].variant}>
									{STATUS[row.status].label}
								</Badge>
								<span className="min-w-0 flex-1 truncate">
									{row.email} · {labels(row.areas)} · {lengthText(row.minutes)}
								</span>
								<span className="shrink-0 text-xs text-muted-foreground">
									{formatDistanceToNow(new Date(row.createdAt), {
										addSuffix: true,
									})}
								</span>
							</li>
						))}
					</ul>
				)}
			</Tile>
		</>
	);
};

export const DevopsSettings = () => {
	const { data: mine } = api.devops.mine.useQuery();
	return (
		<PageContainer>
			<PageHeader
				title="DevOps access"
				description="Terminals, network rules, the platform itself and who may do what. Only the owner and people the owner lets in can use them, and never with an API key or AI tool."
			/>
			<Bento>
				{!mine ? null : mine.owner ? (
					<>
						<MineTile />
						<OwnerTiles />
					</>
				) : (
					<>
						<MineTile />
						<RequestTile />
					</>
				)}
				{mine && !mine.owner && mine.areas.length === 0 && (
					<div className="col-span-full">
						<EmptyState
							icon={ShieldCheck}
							title="Why this exists"
							description="These areas can lock everyone out or reach every server. Asking first keeps a record of who did what, and why."
						/>
					</div>
				)}
			</Bento>
		</PageContainer>
	);
};
