import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { SettingRow, Tile } from "~/components/shared/layout";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { api, type RouterOutputs } from "~/utils/api";

type Policy = RouterOutputs["assistant"]["policy"]["get"]["policy"];
type Mode = Policy["modes"][number];
type CapKey = keyof Policy["caps"];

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
				description="Who can use the assistant on every page. It acts with each person's own access."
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
					<SettingRow
						htmlFor="assistant-everyone"
						label="Everyone in the organization"
						description={
							policy.everyone
								? undefined
								: "Only the roles and people picked below."
						}
						control={
							<Switch
								id="assistant-everyone"
								checked={policy.everyone}
								disabled={!policy.enabled}
								onCheckedChange={(everyone) => update({ everyone })}
							/>
						}
					/>
				</div>
				{!policy.everyone && policy.enabled && (
					<div className="flex flex-col gap-3">
						<fieldset className="flex flex-col gap-2">
							<legend className="mb-1 text-[13px] text-muted-foreground">
								Roles
							</legend>
							<div className="flex flex-wrap gap-x-4 gap-y-2">
								{roles.map((role) => (
									<div key={role} className="flex items-center gap-2">
										<Checkbox
											id={`assistant-role-${role}`}
											checked={policy.roles.includes(role)}
											onCheckedChange={(on) =>
												update({
													roles: toggle(policy.roles, role, on === true),
												})
											}
										/>
										<label
											htmlFor={`assistant-role-${role}`}
											className="text-sm capitalize"
										>
											{role}
										</label>
									</div>
								))}
							</div>
						</fieldset>
						{people.length > 0 && (
							<fieldset className="flex flex-col gap-1">
								<legend className="mb-1 text-[13px] text-muted-foreground">
									Also these people
								</legend>
								<ul className="flex max-h-48 flex-col overflow-y-auto">
									{people.map((entry) => (
										<li
											key={entry.userId}
											className="flex min-h-9 items-center gap-2 text-sm"
										>
											<Checkbox
												id={`assistant-user-${entry.userId}`}
												checked={policy.userIds.includes(entry.userId)}
												onCheckedChange={(on) =>
													update({
														userIds: toggle(
															policy.userIds,
															entry.userId,
															on === true,
														),
													})
												}
											/>
											<label
												htmlFor={`assistant-user-${entry.userId}`}
												className="min-w-0 flex-1 truncate"
											>
												{entry.user.email}
											</label>
											<span className="shrink-0 text-xs capitalize text-muted-foreground">
												{entry.role}
											</span>
										</li>
									))}
								</ul>
							</fieldset>
						)}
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
