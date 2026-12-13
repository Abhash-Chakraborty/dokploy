import type { ComposeWarningKind } from "@dokploy/server/services/abhash/compose/analysis";
import {
	Container,
	FileWarning,
	FolderInput,
	type LucideIcon,
	Network,
	Plug,
	ShieldAlert,
	TriangleAlert,
} from "lucide-react";
import type { ComposeAnalysisOk } from "./use-compose-analysis";

const ICONS: Record<ComposeWarningKind, LucideIcon> = {
	"host-port": Plug,
	"container-name": Container,
	"bind-mount": FolderInput,
	privileged: ShieldAlert,
	"network-mode-host": Network,
	"build-context-outside": TriangleAlert,
	"env-file-missing": FileWarning,
};

export const ComposeWarnings = ({
	warnings,
	title = "Before you deploy",
}: {
	warnings: ComposeAnalysisOk["warnings"];
	title?: string;
}) => {
	if (!warnings.length) return null;
	return (
		<div className="flex flex-col gap-2">
			<p className="text-[13px] font-medium text-muted-foreground">{title}</p>
			<ul className="flex flex-col gap-1.5">
				{warnings.map((warning) => {
					const Icon = ICONS[warning.kind] ?? TriangleAlert;
					return (
						<li
							key={`${warning.service}-${warning.kind}-${warning.message}`}
							className="flex items-start gap-3 rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2.5 text-[13px] leading-5 transition-colors duration-100 hover:border-amber-500/40"
						>
							<span className="grid size-6 shrink-0 place-items-center rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-400">
								<Icon className="size-3.5" aria-hidden />
							</span>
							<span className="min-w-0 pt-0.5">{warning.message}</span>
						</li>
					);
				})}
			</ul>
		</div>
	);
};
