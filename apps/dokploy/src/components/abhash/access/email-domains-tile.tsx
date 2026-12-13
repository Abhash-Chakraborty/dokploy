import { Check, MailCheck, UserMinus, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { SettingRow, Tile } from "~/components/shared/layout";
import { TileSkeleton } from "~/components/shared/skeletons";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { api, type RouterOutputs } from "~/utils/api";

type Policy = RouterOutputs["access"]["emailPolicy"]["get"]["policy"];

const DOMAIN_RE = /^(\*\.)?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const Saved = ({ at }: { at: number }) => {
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

/** Typed values become chips on Enter, comma, space or leaving the field; Backspace removes the last. */
const ChipsInput = ({
	id,
	label,
	help,
	placeholder,
	values,
	kind,
	onChange,
}: {
	id: string;
	label: string;
	help: string;
	placeholder: string;
	values: string[];
	kind: "domain" | "email";
	onChange: (values: string[]) => void;
}) => {
	const [text, setText] = useState("");
	const [error, setError] = useState<string | null>(null);

	const commit = (raw: string) => {
		const entries = raw
			.split(/[\s,;]+/)
			.map((v) => v.trim().toLowerCase().replace(/^@/, ""))
			.filter(Boolean);
		if (entries.length === 0) return;
		const bad = entries.find((v) =>
			kind === "domain" ? !DOMAIN_RE.test(v) : !EMAIL_RE.test(v),
		);
		if (bad) {
			setError(
				kind === "domain"
					? `${bad} isn't a domain, like example.com`
					: `${bad} isn't an email address`,
			);
			return;
		}
		setError(null);
		setText("");
		const next = [...new Set([...values, ...entries])];
		if (next.length !== values.length) onChange(next);
	};

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (["Enter", ",", " ", "Tab"].includes(event.key) && text.trim()) {
			event.preventDefault();
			commit(text);
		} else if (event.key === "Backspace" && !text && values.length) {
			onChange(values.slice(0, -1));
		}
	};

	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			<Label htmlFor={id}>{label}</Label>
			<div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border border-input bg-transparent px-2 py-1.5 transition-colors focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
				{values.map((value) => (
					<Badge key={value} variant="blank" className="pr-1">
						{value}
						<button
							type="button"
							className="grid size-4 place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
							aria-label={`Remove ${value}`}
							onClick={() => onChange(values.filter((v) => v !== value))}
						>
							<X className="size-3" />
						</button>
					</Badge>
				))}
				<input
					id={id}
					value={text}
					placeholder={values.length ? "" : placeholder}
					className="min-w-32 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
					onChange={(event) => {
						setText(event.target.value);
						setError(null);
					}}
					onKeyDown={onKeyDown}
					onPaste={(event) => {
						const pasted = event.clipboardData.getData("text");
						if (/[\s,;]/.test(pasted.trim())) {
							event.preventDefault();
							commit(`${text}${pasted}`);
						}
					}}
					onBlur={() => commit(text)}
				/>
			</div>
			<p
				className={`text-xs ${error ? "text-destructive" : "text-muted-foreground"}`}
			>
				{error ?? help}
			</p>
		</div>
	);
};

/** Which email domains may join the organization. Changes save at once. */
export const EmailDomainsTile = () => {
	const utils = api.useUtils();
	const { data } = api.access.emailPolicy.get.useQuery();
	const save = api.access.emailPolicy.save.useMutation();
	const removeMember = api.access.members.remove.useMutation();
	const [savedAt, setSavedAt] = useState(0);
	const [pending, setPending] = useState<{
		policy: Policy;
		message: string;
	} | null>(null);

	if (!data) return <TileSkeleton span={12} lines={5} />;

	const { policy, outside } = data;

	const persist = async (next: Policy, allowSelf = false) => {
		const previous = policy;
		utils.access.emailPolicy.get.setData(undefined, (old) =>
			old ? { ...old, policy: next } : old,
		);
		try {
			const result = await save.mutateAsync({ ...next, allowSelf });
			utils.access.emailPolicy.get.setData(undefined, result);
			setSavedAt(Date.now());
		} catch (error) {
			utils.access.emailPolicy.get.setData(undefined, (old) =>
				old ? { ...old, policy: previous } : old,
			);
			const shape = error as { data?: { code?: string }; message?: string };
			if (shape.data?.code === "PRECONDITION_FAILED") {
				setPending({ policy: next, message: shape.message ?? "" });
				return;
			}
			toast.error(shape.message ?? "Couldn't save");
		}
	};

	const update = (patch: Partial<Policy>) => persist({ ...policy, ...patch });
	const restricted = policy.allowed.length > 0 || policy.blocked.length > 0;

	return (
		<>
			<Tile
				span={12}
				title="Email domains"
				description="Who may join this organization by invitation, SSO, SCIM or a password you set. People already in stay; owners can always sign in."
				actions={<Saved at={savedAt} />}
			>
				<div className="grid gap-4 @3xl/bento:grid-cols-3">
					<ChipsInput
						id="email-allowed"
						label="Allowed domains"
						help="Empty lets any domain in. Use *.example.com for its subdomains."
						placeholder="example.com"
						values={policy.allowed}
						kind="domain"
						onChange={(allowed) => update({ allowed })}
					/>
					<ChipsInput
						id="email-blocked"
						label="Blocked domains"
						help="Always turned away, even if also allowed."
						placeholder="users.noreply.github.com"
						values={policy.blocked}
						kind="domain"
						onChange={(blocked) => update({ blocked })}
					/>
					<ChipsInput
						id="email-exceptions"
						label="Exceptions"
						help="Single addresses that may join whatever their domain."
						placeholder="name@partner.example"
						values={policy.exceptions}
						kind="email"
						onChange={(exceptions) => update({ exceptions })}
					/>
				</div>
				<div className="divide-y divide-border/70 border-t border-border/70">
					<SettingRow
						htmlFor="email-externals-any"
						label="External members may come from any domain"
						description={
							policy.allowed.length
								? "Blocked domains still apply to them."
								: "Only matters once you list allowed domains."
						}
						control={
							<Switch
								id="email-externals-any"
								checked={policy.externalsAnyDomain}
								onCheckedChange={(externalsAnyDomain) =>
									update({ externalsAnyDomain })
								}
							/>
						}
					/>
				</div>
				<div className="flex flex-col gap-2">
					<div className="flex items-center gap-2">
						<p className="text-[13px] text-muted-foreground">
							Members outside these rules
						</p>
						{outside.length > 0 && (
							<Badge variant="yellow">{outside.length}</Badge>
						)}
					</div>
					{outside.length === 0 ? (
						<div className="flex items-center gap-3 rounded-lg border border-dashed border-border px-3 py-2.5">
							<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
								<MailCheck className="size-4" aria-hidden />
							</span>
							<p className="text-[13px] text-muted-foreground">
								{restricted
									? "Everyone here matches the rules."
									: "No rules yet, so nobody is outside them. Add an allowed or blocked domain to limit who can join."}
							</p>
						</div>
					) : (
						<ul className="flex max-h-64 flex-col divide-y divide-border/50 overflow-y-auto rounded-lg border border-border/70">
							{outside.map((entry) => (
								<li
									key={entry.memberId}
									className="flex min-h-11 items-center gap-3 px-3 py-1.5 text-sm"
								>
									<div className="min-w-0 flex-1">
										<p className="truncate">{entry.email}</p>
										<p className="truncate text-xs text-muted-foreground">
											{entry.reason}
										</p>
									</div>
									<span className="hidden shrink-0 text-xs capitalize text-muted-foreground sm:inline">
										{entry.role}
									</span>
									{entry.external && <Badge variant="orange">External</Badge>}
									<DialogAction
										title={`Remove ${entry.email}?`}
										description="They lose access to this organization. Their account is kept if they belong to other organizations."
										type="destructive"
										onClick={async () => {
											await removeMember
												.mutateAsync({ memberId: entry.memberId })
												.then(async () => {
													await Promise.all([
														utils.access.emailPolicy.get.invalidate(),
														utils.access.members.list.invalidate(),
													]);
													toast.success("Member removed");
												})
												.catch((error: Error) => toast.error(error.message));
										}}
									>
										<Button
											variant="ghost"
											size="icon"
											aria-label={`Remove ${entry.email}`}
										>
											<UserMinus className="size-4" />
										</Button>
									</DialogAction>
								</li>
							))}
						</ul>
					)}
				</div>
			</Tile>
			<AlertDialog
				open={!!pending}
				onOpenChange={(open) => {
					if (!open) setPending(null);
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							Save rules that leave out your domain?
						</AlertDialogTitle>
						<AlertDialogDescription>
							{pending?.message} You stay in either way.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Keep the old rules</AlertDialogCancel>
						<AlertDialogAction
							onClick={() => {
								if (pending) void persist(pending.policy, true);
								setPending(null);
							}}
						>
							Save anyway
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
};
