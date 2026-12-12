import { Minus, Pencil, Plus } from "lucide-react";
import { type ReactNode, useCallback, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { cn } from "~/lib/utils";
import { diffEnv, type EnvDiffEntry, maskPreview } from "./env-rows";

export type EnvReviewSection = { label: string; before: string; after: string };

type Pending = {
	sections: { label: string; diff: ReturnType<typeof diffEnv> }[];
	resolve: (ok: boolean) => void;
};

const kinds = [
	{
		key: "added",
		label: "Added",
		icon: Plus,
		tone: "text-emerald-600 dark:text-emerald-400 bg-emerald-500/10",
	},
	{
		key: "changed",
		label: "Changed",
		icon: Pencil,
		tone: "text-amber-600 dark:text-amber-400 bg-amber-500/10",
	},
	{
		key: "removed",
		label: "Removed",
		icon: Minus,
		tone: "text-destructive bg-destructive/10",
	},
] as const;

const DiffRow = ({ entry }: { entry: EnvDiffEntry }) => (
	<li className="flex min-w-0 items-center justify-between gap-3 py-1.5 font-mono text-[13px]">
		<span className="truncate">{entry.key}</span>
		<span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
			{entry.before !== undefined && (
				<span className="line-through">
					{maskPreview(entry.before) || "empty"}
				</span>
			)}
			{entry.before !== undefined && entry.after !== undefined && (
				<span>to</span>
			)}
			{entry.after !== undefined && (
				<span>{maskPreview(entry.after) || "empty"}</span>
			)}
		</span>
	</li>
);

export const useEnvReview = () => {
	const [pending, setPending] = useState<Pending | null>(null);
	const pendingRef = useRef<Pending | null>(null);

	const close = (ok: boolean) => {
		pendingRef.current?.resolve(ok);
		pendingRef.current = null;
		setPending(null);
	};

	const confirm = useCallback((sections: EnvReviewSection[]) => {
		const diffs = sections
			.map((section) => ({
				label: section.label,
				diff: diffEnv(section.before, section.after),
			}))
			.filter(
				({ diff }) =>
					diff.added.length + diff.changed.length + diff.removed.length > 0,
			);
		if (diffs.length === 0) return Promise.resolve(true);
		return new Promise<boolean>((resolve) => {
			const next = { sections: diffs, resolve };
			pendingRef.current = next;
			setPending(next);
		});
	}, []);

	const dialog: ReactNode = (
		<Dialog open={!!pending} onOpenChange={(open) => !open && close(false)}>
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>Review changes</DialogTitle>
					<DialogDescription>
						Values stay hidden here. Nothing is saved until you confirm.
					</DialogDescription>
				</DialogHeader>
				<div className="flex max-h-[60vh] flex-col gap-5 overflow-y-auto">
					{pending?.sections.map((section) => (
						<div key={section.label} className="flex flex-col gap-3">
							{pending.sections.length > 1 && (
								<p className="font-medium text-sm">{section.label}</p>
							)}
							{kinds.map(({ key, label, icon: Icon, tone }) => {
								const entries = section.diff[key];
								if (entries.length === 0) return null;
								return (
									<div key={key} className="rounded-lg border px-3 py-2">
										<div className="flex items-center gap-2 text-sm">
											<span
												className={cn(
													"grid size-5 place-items-center rounded-md",
													tone,
												)}
											>
												<Icon className="size-3" />
											</span>
											<span className="font-medium">{label}</span>
											<span className="text-muted-foreground tabular-nums">
												{entries.length}
											</span>
										</div>
										<ul className="mt-1 divide-y">
											{entries.map((entry) => (
												<DiffRow key={entry.key} entry={entry} />
											))}
										</ul>
									</div>
								);
							})}
						</div>
					))}
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={() => close(false)}>
						Keep editing
					</Button>
					<Button onClick={() => close(true)}>Save changes</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);

	return { confirm, dialog };
};
