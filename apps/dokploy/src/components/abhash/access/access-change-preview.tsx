import { Users } from "lucide-react";
import { type ReactNode, useState } from "react";
import { FormActions } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "~/components/ui/sheet";
import { api, type RouterOutputs } from "~/utils/api";
import { SCOPE_META, useScopeNames } from "./grants-editor";

type Change =
	RouterOutputs["access"]["preview"]["members"][number]["changes"][number];

const RESOURCE_LABELS: Record<string, string> = {
	envVars: "service variables",
	projectEnvVars: "project variables",
	environmentEnvVars: "environment variables",
	volumeBackup: "volume backups",
	gitProviders: "git providers",
	sshKeys: "SSH keys",
	traefikFiles: "Traefik files",
};

const permissionLabel = (key: string) => {
	const [resource = "", action = ""] = key.split(":");
	return `${action} ${RESOURCE_LABELS[resource] ?? resource}`;
};

const ChangeLine = ({ sign, keys }: { sign: "+" | "−"; keys: string[] }) =>
	keys.length ? (
		<p
			className={
				sign === "+"
					? "text-xs text-emerald-600 dark:text-emerald-400"
					: "text-xs text-red-600 dark:text-red-400"
			}
		>
			{sign === "+" ? "Gains" : "Loses"}: {keys.map(permissionLabel).join(", ")}
		</p>
	) : null;

type Props = {
	children: ReactNode;
	confirmLabel: string;
	onConfirm: () => Promise<void>;
	isPending: boolean;
};

/**
 * Lists every member whose effective rights change when the pending switch is
 * applied, before anything changes.
 */
export const AccessChangePreview = ({
	children,
	confirmLabel,
	onConfirm,
	isPending,
}: Props) => {
	const [open, setOpen] = useState(false);
	const { data, isLoading } = api.access.preview.useQuery(undefined, {
		enabled: open,
	});
	const { data: scopes } = api.access.scopes.useQuery(undefined, {
		enabled: open,
	});
	const scopeName = useScopeNames(scopes);

	const where = (change: Change) =>
		change.scopeType === "flags"
			? "What the menus and buttons offer"
			: `${SCOPE_META[change.scopeType].label}: ${scopeName(change.scopeType, change.scopeId)}`;

	return (
		<Sheet open={open} onOpenChange={setOpen}>
			<SheetTrigger asChild>{children}</SheetTrigger>
			<SheetContent className="w-full overflow-x-hidden overflow-y-auto sm:max-w-xl">
				<SheetHeader>
					<SheetTitle>Who this changes</SheetTitle>
					<SheetDescription>
						{data?.mode === "engine"
							? "Before and after turning on per-project access, for each member and scope."
							: "Menus and buttons will follow each member's grants, so they match what the server allows."}
					</SheetDescription>
				</SheetHeader>
				<div className="flex flex-col gap-4 px-4 pb-6">
					{isLoading || !data ? (
						<ListSkeleton rowHeight={64} />
					) : data.members.length === 0 ? (
						<div className="flex items-center gap-3 rounded-lg bg-muted/40 p-3 text-sm">
							<Users className="size-4 shrink-0 text-muted-foreground" />
							Nobody's access changes. Checked {data.checked} members; owners
							and admins always reach everything.
						</div>
					) : (
						<>
							<p className="text-sm text-muted-foreground">
								{data.members.length} of {data.checked} members change.
							</p>
							<ul className="divide-y divide-border/60 border-y border-border/60">
								{data.members.map((m) => (
									<li key={m.memberId} className="flex flex-col gap-2 py-3">
										<div className="flex min-w-0 items-baseline gap-2">
											<span className="truncate text-sm font-medium">
												{m.name || m.email}
											</span>
											<span className="shrink-0 text-xs text-muted-foreground">
												{m.role}
											</span>
										</div>
										{m.changes.map((c) => (
											<div
												key={`${c.scopeType}:${c.scopeId}`}
												className="flex flex-col gap-0.5 pl-3"
											>
												<p className="truncate text-xs text-muted-foreground">
													{where(c)}
												</p>
												<ChangeLine sign="+" keys={c.gained} />
												<ChangeLine sign="−" keys={c.lost} />
											</div>
										))}
									</li>
								))}
							</ul>
						</>
					)}
					<FormActions className="pt-0">
						<Button variant="outline" onClick={() => setOpen(false)}>
							Cancel
						</Button>
						<Button
							disabled={!data}
							isLoading={isPending}
							onClick={async () => {
								await onConfirm();
								setOpen(false);
							}}
						>
							{confirmLabel}
						</Button>
					</FormActions>
				</div>
			</SheetContent>
		</Sheet>
	);
};
