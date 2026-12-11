import { Variable } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CodeEditor } from "~/components/shared/code-editor";
import { EmptyState, Section } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";

const LAYERS = [
	["Organization", "${{organization.KEY}}", "Every project. Set here."],
	["Project", "${{project.KEY}}", "Every environment of one project."],
	["Environment", "${{environment.KEY}}", "Every service in one environment."],
	["Service", "KEY=value", "One service. Wins over everything above."],
] as const;

export const OrganizationVariables = () => {
	const utils = api.useUtils();
	const { data } = api.vault.organizationVariables.useQuery();
	const save = api.vault.setOrganizationVariables.useMutation();
	const [draft, setDraft] = useState<string | null>(null);

	useEffect(() => {
		if (data?.env !== undefined && data.env !== null) setDraft(data.env);
	}, [data?.env]);

	const dirty = data?.env !== null && draft !== null && draft !== data?.env;

	return (
		<div className="flex flex-col gap-8">
			<Section
				title="How layers combine"
				description="A service gets only the variables in its own list. Pull a shared value in by reference; any layer can mark a value secret with ${{secret.NAME}} or ${{vault.<provider>.<ref>}}."
			>
				<ol className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
					{LAYERS.map(([name, syntax, hint], index) => (
						<li
							key={name}
							className="flex min-w-0 flex-col gap-1 rounded-xl border border-border/70 bg-card/40 px-4 py-3"
						>
							<span className="text-xs text-muted-foreground tabular-nums">
								{index + 1}. {name}
							</span>
							<code className="truncate font-mono text-[13px]">{syntax}</code>
							<span className="text-xs text-muted-foreground">{hint}</span>
						</li>
					))}
				</ol>
			</Section>
			<Section
				title="Organization variables"
				description={
					data?.canEdit
						? "Shared by every project. Values are encrypted at rest; use a vault secret for anything sensitive."
						: "Shared by every project. Only admins can see and change the values."
				}
				actions={
					data?.canEdit ? (
						<Button
							disabled={!dirty}
							isLoading={save.isPending}
							onClick={async () => {
								await save
									.mutateAsync({ env: draft ?? "" })
									.then(async () => {
										toast.success("Organization variables saved");
										await utils.vault.organizationVariables.invalidate();
									})
									.catch((error) => toast.error(error.message));
							}}
						>
							Save
						</Button>
					) : undefined
				}
			>
				{!data ? (
					<ListSkeleton rowHeight={40} />
				) : data.canEdit ? (
					<CodeEditor
						language="properties"
						lineWrapping
						wrapperClassName="h-80 font-mono rounded-lg border border-border/70"
						placeholder={"SUPPORT_EMAIL=help@example.com\nREGION=eu-west-1"}
						value={draft ?? ""}
						onChange={(value) => setDraft(value)}
					/>
				) : data.keys.length === 0 ? (
					<EmptyState
						icon={Variable}
						title="No organization variables"
						description="An admin can add values every project shares."
					/>
				) : (
					<ul className="flex flex-wrap gap-2">
						{data.keys.map((key) => (
							<li key={key}>
								<code className="rounded-md bg-muted px-2 py-1 font-mono text-xs">
									{`\${{organization.${key}}}`}
								</code>
							</li>
						))}
					</ul>
				)}
			</Section>
		</div>
	);
};
