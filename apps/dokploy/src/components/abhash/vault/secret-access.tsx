import { Plus, Users, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api, type RouterOutputs } from "~/utils/api";

type Secret = RouterOutputs["vault"]["list"][number];
type Right = "use" | "read" | "manage";
type Subject = { type: "user" | "role" | "project"; id: string };
type Access = Record<Right, Subject[]>;

const RIGHTS: { right: Right; title: string; help: string }[] = [
	{
		right: "use",
		title: "Can use",
		help: "Pick it in the env editor and deploy with it.",
	},
	{
		right: "read",
		title: "Can see the value",
		help: "Also reveal the value, with their password.",
	},
	{
		right: "manage",
		title: "Can manage",
		help: "Also change the value, rotate it and edit this list.",
	},
];

const STATIC_ROLES = ["owner", "admin", "member"];

export const SecretAccessDialog = ({ secret }: { secret: Secret }) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const initial = (secret.access ?? {}) as Partial<Access>;
	const [access, setAccess] = useState<Access>({
		use: initial.use ?? [],
		read: initial.read ?? [],
		manage: initial.manage ?? [],
	});
	const [draft, setDraft] = useState<{ right: Right; type: Subject["type"] }>({
		right: "use",
		type: "user",
	});
	const { data: members } = api.user.all.useQuery(undefined, {
		enabled: open,
		retry: false,
	});
	const { data: roles } = api.customRole.all.useQuery(undefined, {
		enabled: open,
		retry: false,
	});
	const { data: scopes } = api.vault.scopes.useQuery(undefined, {
		enabled: open,
	});
	const save = api.vault.setAccess.useMutation();

	const options: Record<Subject["type"], { id: string; label: string }[]> = {
		user: (members ?? []).map((m) => ({
			id: m.userId,
			label: m.user.email,
		})),
		role: [
			...STATIC_ROLES,
			...(roles ?? [])
				.map((r) => r.role)
				.filter((r) => !STATIC_ROLES.includes(r)),
		].map((role) => ({ id: role, label: role })),
		project: (scopes ?? []).map((p) => ({ id: p.projectId, label: p.name })),
	};

	const labelOf = (subject: Subject) =>
		options[subject.type].find((o) => o.id === subject.id)?.label ?? subject.id;

	const add = (id: string) => {
		const list = access[draft.right];
		if (list.some((s) => s.type === draft.type && s.id === id)) return;
		setAccess({
			...access,
			[draft.right]: [...list, { type: draft.type, id }],
		});
	};

	const remove = (right: Right, subject: Subject) =>
		setAccess({
			...access,
			[right]: access[right].filter(
				(s) => !(s.type === subject.type && s.id === subject.id),
			),
		});

	const restricted = RIGHTS.some(({ right }) => access[right].length > 0);

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button
					variant="ghost"
					size="icon"
					aria-label={`Who can use ${secret.name}`}
				>
					<Users className="size-4" />
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>Who can use {secret.name}</DialogTitle>
					<DialogDescription>
						{restricted
							? "Only the people, roles and projects below get in. Owners and admins always do."
							: "Anyone who can reach its scope can use it. Add someone below to limit it to a list."}
					</DialogDescription>
				</DialogHeader>
				<div className="space-y-4">
					{RIGHTS.map(({ right, title, help }) => (
						<div key={right} className="space-y-1.5">
							<div className="flex items-baseline justify-between gap-2">
								<p className="text-sm font-medium">{title}</p>
								<p className="text-xs text-muted-foreground">{help}</p>
							</div>
							<div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border bg-muted/20 p-1.5">
								{access[right].length === 0 && (
									<span className="px-1 text-xs text-muted-foreground">
										Nobody listed
									</span>
								)}
								{access[right].map((subject) => (
									<Badge
										key={`${subject.type}:${subject.id}`}
										variant="secondary"
										className="gap-1"
									>
										<span className="text-muted-foreground">
											{subject.type === "user"
												? "Person"
												: subject.type === "role"
													? "Role"
													: "Project"}
										</span>
										{labelOf(subject)}
										<button
											type="button"
											aria-label={`Remove ${labelOf(subject)}`}
											className="rounded-sm hover:text-destructive"
											onClick={() => remove(right, subject)}
										>
											<X className="size-3" />
										</button>
									</Badge>
								))}
							</div>
						</div>
					))}
					<div className="flex flex-wrap items-center gap-2 border-t pt-4">
						<Plus className="size-4 text-muted-foreground" />
						<Select
							value={draft.right}
							onValueChange={(right) =>
								setDraft({ ...draft, right: right as Right })
							}
						>
							<SelectTrigger className="w-40">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{RIGHTS.map(({ right, title }) => (
									<SelectItem key={right} value={right}>
										{title}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Select
							value={draft.type}
							onValueChange={(type) =>
								setDraft({ ...draft, type: type as Subject["type"] })
							}
						>
							<SelectTrigger className="w-28">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="user">Person</SelectItem>
								<SelectItem value="role">Role</SelectItem>
								<SelectItem value="project">Project</SelectItem>
							</SelectContent>
						</Select>
						<Select value="" onValueChange={add}>
							<SelectTrigger className="min-w-40 flex-1">
								<SelectValue placeholder="Pick one to add" />
							</SelectTrigger>
							<SelectContent>
								{options[draft.type].length === 0 && (
									<p className="px-2 py-1.5 text-xs text-muted-foreground">
										Nothing to pick here
									</p>
								)}
								{options[draft.type].map((option) => (
									<SelectItem key={option.id} value={option.id}>
										{option.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<p className="text-xs text-muted-foreground">
						A project on any list also limits deploys: only services in listed
						projects can resolve this secret.
					</p>
				</div>
				<DialogFooter>
					<Button
						isLoading={save.isPending}
						onClick={async () => {
							await save
								.mutateAsync({ id: secret.id, access })
								.then(async () => {
									toast.success("Access saved");
									setOpen(false);
									await utils.vault.list.invalidate();
								})
								.catch((error: Error) => toast.error(error.message));
						}}
					>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
