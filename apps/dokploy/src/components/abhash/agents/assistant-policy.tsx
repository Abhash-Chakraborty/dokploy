import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { SettingRow, Tile } from "~/components/shared/layout";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { api, type RouterOutputs } from "~/utils/api";

type Policy = RouterOutputs["assistant"]["policy"]["get"]["policy"];
type Mode = Policy["modes"][number];
type CapKey = keyof Policy["caps"];
type Level = Policy["levels"]["roles"][string];
type Group = Policy["groups"][number];

const LEVELS: { value: Level; label: string }[] = [
	{ value: "off", label: "Off" },
	{ value: "read", label: "Read-only" },
	{ value: "full", label: "Full" },
];

const GROUPS: { value: Group; label: string; help: string }[] = [
	{
		value: "deploy",
		label: "Deploys",
		help: "Deploy, roll back, read deployments",
	},
	{
		value: "env",
		label: "Variables and secrets",
		help: "Change variables, create Vault secrets",
	},
	{ value: "domains", label: "Domains", help: "Add domains to services" },
	{
		value: "servers",
		label: "Servers",
		help: "Fleet, containers, firewall, playbooks",
	},
	{
		value: "backups",
		label: "Backups",
		help: "Run backups, restore drills, recovery",
	},
	{ value: "ci", label: "CI", help: "Runs, logs, reruns, CI settings" },
	{
		value: "security",
		label: "Security",
		help: "Leaked keys and workflow findings",
	},
	{
		value: "ui",
		label: "Using the page",
		help: "Point at, open and press things in the browser",
	},
];

const roleLevel = (policy: Policy, role: string): Level =>
	policy.levels.roles[role] ??
	(policy.everyone || policy.roles.includes(role) ? "full" : "off");

const LevelPicker = ({
	label,
	value,
	disabled,
	onChange,
}: {
	label: string;
	value: Level;
	disabled?: boolean;
	onChange: (level: Level) => void;
}) => (
	<Tabs value={value} onValueChange={(next) => onChange(next as Level)}>
		<TabsList variant="segmented" aria-label={label} className="h-7">
			{LEVELS.map((level) => (
				<TabsTrigger
					key={level.value}
					value={level.value}
					disabled={disabled}
					className="px-2.5 text-xs"
				>
					{level.label}
				</TabsTrigger>
			))}
		</TabsList>
	</Tabs>
);

const MODE_ROWS: { value: Mode; label: string; help: string }[] = [
	{ value: "ask", label: "Ask", help: "Looks things up. Changes nothing." },
	{
		value: "propose",
		label: "Propose",
		help: "Suggests changes; the person runs each one.",
	},
	{
		value: "act",
		label: "Act",
		help: "Makes changes on its own. Destructive steps still wait for approval.",
	},
];

const CAP_ROWS: { key: CapKey; label: string }[] = [
	{ key: "messages", label: "Messages" },
	{ key: "actions", label: "Actions it runs" },
	{ key: "tokens", label: "Model tokens" },
];

const BASE_ROLES = ["owner", "admin", "member"];

const toggle = (list: string[], value: string, on: boolean) =>
	on ? [...new Set([...list, value])] : list.filter((item) => item !== value);

const Saved = ({ at }: { at: number }) => {
	const [visible, setVisible] = useState(false);
	useEffect(() => {
		if (!at) return;
		setVisible(true);
		const timer = setTimeout(() => setVisible(false), 1600);
		return () => clearTimeout(timer);
	}, [at]);
	return (
		<span
			aria-live="polite"
			className={`flex items-center gap-1 text-xs text-muted-foreground transition-opacity duration-100 ${visible ? "opacity-100" : "opacity-0"}`}
		>
			<Check className="size-3" /> Saved
		</span>
	);
};

/** A number field that saves on blur; empty means no cap. */
const CapInput = ({
	id,
	value,
	onSave,
}: {
	id: string;
	value: number | null;
	onSave: (value: number | null) => void;
}) => {
	const [text, setText] = useState(value === null ? "" : String(value));
	const last = useRef(value);
	useEffect(() => {
		if (value !== last.current) {
			last.current = value;
			setText(value === null ? "" : String(value));
		}
	}, [value]);
	return (
		<Input
			id={id}
			inputMode="numeric"
			placeholder="No cap"
			value={text}
			className="h-8 w-28 text-right tabular-nums"
			onChange={(event) => setText(event.target.value.replace(/[^\d]/g, ""))}
			onBlur={() => {
				const next = text === "" ? null : Number(text);
				if (next !== value) onSave(next);
			}}
			onKeyDown={(event) => {
				if (event.key === "Enter") event.currentTarget.blur();
			}}
		/>
	);
};

/** The organization's rules for the in-app assistant. Changes save at once. */
export const AssistantPolicyTiles = () => {
	const utils = api.useUtils();
	const { data } = api.assistant.policy.get.useQuery();
	const { data: members } = api.user.all.useQuery();
	const { data: customRoles } = api.customRole.all.useQuery();
	const save = api.assistant.policy.save.useMutation();
	const [savedAt, setSavedAt] = useState(0);

	if (!data) {
		return (
			<>
				<TileSkeleton span={6} lines={4} />
				<TileSkeleton span={6} lines={4} />
			</>
		);
	}

	const { policy, tools, maxSteps } = data;
	const update = async (patch: Partial<Policy>) => {
		const next = { ...policy, ...patch };
		utils.assistant.policy.get.setData(undefined, (old) =>
			old ? { ...old, policy: next } : old,
		);
		try {
			await save.mutateAsync(next);
			setSavedAt(Date.now());
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Couldn't save");
		} finally {
			await Promise.all([
				utils.assistant.policy.get.invalidate(),
				utils.assistant.state.invalidate(),
			]);
		}
	};

	const roles = [
		...BASE_ROLES,
		...(customRoles ?? [])
			.map((entry) => entry.role)
			.filter((role) => !BASE_ROLES.includes(role)),
	];
	const people = (members ?? []).filter(
		(entry) => !entry.user.email.endsWith("@agents.invalid"),
	);
	const writeTools = tools.filter((entry) => !entry.readOnly);
	const readTools = tools.filter((entry) => entry.readOnly);

	return (
		<>
			<Tile
				span={6}
				title="Assistant"
				description="Who can use it. Off hides it, read-only keeps it to looking things up, full allows changes. It always acts with the person's own access."
				actions={<Saved at={savedAt} />}
			>
				<div className="divide-y divide-border/70">
					<SettingRow
						htmlFor="assistant-enabled"
						label="Turn on the assistant"
						className="pt-0"
						control={
							<Switch
								id="assistant-enabled"
								checked={policy.enabled}
								onCheckedChange={(enabled) => update({ enabled })}
							/>
						}
					/>
				</div>
				<div className="flex flex-col gap-1">
					<p className="text-[13px] text-muted-foreground">By role</p>
					<ul className="flex flex-col divide-y divide-border/50">
						{roles.map((role) => (
							<li
								key={role}
								className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-1.5"
							>
								<span className="text-sm capitalize">{role}</span>
								<LevelPicker
									label={`Assistant for ${role}`}
									value={roleLevel(policy, role)}
									disabled={!policy.enabled}
									onChange={(level) =>
										update({
											levels: {
												...policy.levels,
												roles: { ...policy.levels.roles, [role]: level },
											},
										})
									}
								/>
							</li>
						))}
					</ul>
				</div>
				{people.length > 0 && (
					<div className="flex flex-col gap-1">
						<p className="text-[13px] text-muted-foreground">
							By person, over their role
						</p>
						<ul className="flex max-h-56 flex-col divide-y divide-border/50 overflow-y-auto">
							{people.map((entry) => (
								<li
									key={entry.userId}
									className="flex min-h-11 items-center gap-2 py-1.5 text-sm"
								>
									<span className="min-w-0 flex-1 truncate">
										{entry.user.email}
									</span>
									<span className="shrink-0 text-xs capitalize text-muted-foreground">
										{entry.role}
									</span>
									<Select
										value={policy.levels.users[entry.userId] ?? "role"}
										disabled={!policy.enabled}
										onValueChange={(value) => {
											const users = { ...policy.levels.users };
											if (value === "role") delete users[entry.userId];
											else users[entry.userId] = value as Level;
											update({ levels: { ...policy.levels, users } });
										}}
									>
										<SelectTrigger
											size="sm"
											className="w-32 shrink-0"
											aria-label={`Assistant for ${entry.user.email}`}
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="role">Role's setting</SelectItem>
											{LEVELS.map((level) => (
												<SelectItem key={level.value} value={level.value}>
													{level.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</li>
							))}
						</ul>
					</div>
				)}
			</Tile>

			<Tile
				span={6}
				title="Modes and limits"
				description="Each person picks a mode in the panel. Caps count per person and reset at midnight UTC."
			>
				<div className="divide-y divide-border/70">
					{MODE_ROWS.map((row, index) => (
						<SettingRow
							key={row.value}
							htmlFor={`assistant-mode-${row.value}`}
							label={row.label}
							description={row.help}
							className={index === 0 ? "pt-0" : undefined}
							control={
								<Switch
									id={`assistant-mode-${row.value}`}
									checked={policy.modes.includes(row.value)}
									disabled={
										policy.modes.length === 1 &&
										policy.modes.includes(row.value)
									}
									onCheckedChange={(on) =>
										update({
											modes: toggle(policy.modes, row.value, on) as Mode[],
										})
									}
								/>
							}
						/>
					))}
					{CAP_ROWS.map((row) => (
						<SettingRow
							key={row.key}
							htmlFor={`assistant-cap-${row.key}`}
							label={`${row.label} a day`}
							control={
								<CapInput
									id={`assistant-cap-${row.key}`}
									value={policy.caps[row.key]}
									onSave={(value) =>
										update({ caps: { ...policy.caps, [row.key]: value } })
									}
								/>
							}
						/>
					))}
					<SettingRow
						htmlFor="assistant-steps"
						label="Steps per reply"
						description={`Tool rounds one message may take, at most ${maxSteps}.`}
						control={
							<CapInput
								id="assistant-steps"
								value={policy.maxSteps}
								onSave={(value) =>
									update({
										maxSteps: Math.min(maxSteps, Math.max(1, value ?? 1)),
									})
								}
							/>
						}
					/>
				</div>
			</Tile>

			<Tile
				span={12}
				title="Tool groups"
				description="Whole areas the assistant may touch. A turned-off group hides its tools from everyone, read-only tools included."
			>
				<div className="grid gap-x-8 @3xl/bento:grid-cols-2">
					{GROUPS.map((group) => (
						<SettingRow
							key={group.value}
							htmlFor={`assistant-group-${group.value}`}
							label={group.label}
							description={group.help}
							control={
								<Switch
									id={`assistant-group-${group.value}`}
									checked={policy.groups.includes(group.value)}
									onCheckedChange={(on) =>
										update({
											groups: toggle(policy.groups, group.value, on) as Group[],
										})
									}
								/>
							}
						/>
					))}
				</div>
			</Tile>

			<Tile
				span={12}
				title="Tools"
				description="What the assistant may use. Tools that reveal secret values are never offered."
			>
				<SettingRow
					htmlFor="assistant-approve-all"
					label="Every change waits for approval"
					description="In Act mode too. Destructive steps always wait."
					className="pt-0"
					control={
						<Switch
							id="assistant-approve-all"
							checked={policy.approveAllWrites}
							onCheckedChange={(approveAllWrites) =>
								update({ approveAllWrites })
							}
						/>
					}
				/>
				<div className="grid gap-x-8 @3xl/bento:grid-cols-2">
					<ul className="flex flex-col divide-y divide-border/50">
						<li className="pb-1 text-[13px] text-muted-foreground">
							Changes things
						</li>
						{writeTools.map((entry) => {
							const allowed = !policy.disabledTools.includes(entry.name);
							const askFirst =
								entry.destructive ||
								policy.approveAllWrites ||
								policy.approveTools.includes(entry.name);
							return (
								<li
									key={entry.name}
									className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-1.5"
								>
									<div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
										<Switch
											id={`assistant-tool-${entry.name}`}
											size="sm"
											checked={allowed}
											onCheckedChange={(on) =>
												update({
													disabledTools: toggle(
														policy.disabledTools,
														entry.name,
														!on,
													),
												})
											}
										/>
										<label
											htmlFor={`assistant-tool-${entry.name}`}
											className="truncate font-mono text-[13px]"
										>
											{entry.name}
										</label>
										{entry.destructive && (
											<Badge variant="orange">destructive</Badge>
										)}
									</div>
									<div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
										<Checkbox
											id={`assistant-approve-${entry.name}`}
											checked={askFirst}
											disabled={
												!allowed || entry.destructive || policy.approveAllWrites
											}
											onCheckedChange={(on) =>
												update({
													approveTools: toggle(
														policy.approveTools,
														entry.name,
														on === true,
													),
												})
											}
										/>
										<label htmlFor={`assistant-approve-${entry.name}`}>
											Ask first
										</label>
									</div>
								</li>
							);
						})}
					</ul>
					<ul className="flex flex-col divide-y divide-border/50">
						<li className="pb-1 pt-3 text-[13px] text-muted-foreground @3xl/bento:pt-0">
							Reads only
						</li>
						{readTools.map((entry) => (
							<li
								key={entry.name}
								className="flex min-h-11 items-center py-1.5"
							>
								<div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
									<Switch
										id={`assistant-tool-${entry.name}`}
										size="sm"
										checked={!policy.disabledTools.includes(entry.name)}
										onCheckedChange={(on) =>
											update({
												disabledTools: toggle(
													policy.disabledTools,
													entry.name,
													!on,
												),
											})
										}
									/>
									<label
										htmlFor={`assistant-tool-${entry.name}`}
										className="truncate font-mono text-[13px]"
									>
										{entry.name}
									</label>
								</div>
							</li>
						))}
					</ul>
				</div>
			</Tile>
		</>
	);
};
