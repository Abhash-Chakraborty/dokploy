import { FileSearch, ListPlus, Variable } from "lucide-react";
import { toast } from "sonner";
import { LinesSkeleton } from "~/components/dashboard/shared/service-skeletons";
import { AlertBlock } from "~/components/shared/alert-block";
import { Bento, EmptyState, StatTile } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { usePermissions } from "~/hooks/use-permissions";
import { api } from "~/utils/api";
import { ComposeWarnings } from "./compose-warnings";
import {
	type ComposeAnalysisOk,
	useComposeAnalysis,
} from "./use-compose-analysis";

type EnvRow = ComposeAnalysisOk["env"][number];

const SOURCE: Record<EnvRow["from"], string> = {
	"${}": "Compose file",
	env_file: "env_file .env",
	".env.example": ".env.example",
};

const rank = (row: EnvRow) =>
	row.missing ? (row.required && row.default === undefined ? 0 : 1) : 2;

const StateBadge = ({ row }: { row: EnvRow }) => {
	if (!row.missing && row.isSet)
		return (
			<Badge variant="green" className="h-5 px-2">
				Set
			</Badge>
		);
	if (!row.missing)
		return (
			<Badge variant="blue" className="h-5 px-2">
				From Dokploy
			</Badge>
		);
	if (row.required && row.default === undefined)
		return (
			<Badge variant="red" className="h-5 px-2">
				Needs a value
			</Badge>
		);
	return (
		<Badge variant="orange" className="h-5 px-2">
			Not set
		</Badge>
	);
};

export const ComposeEnvHelper = ({
	composeId,
	onAdded,
}: {
	composeId: string;
	/** Called after variables are saved, so the editor above can reload. */
	onAdded?: () => void;
}) => {
	const { data: permissions } = usePermissions();
	const canWrite = permissions?.envVars.write ?? false;
	const canFetch = permissions?.service.create ?? false;
	const utils = api.useUtils();
	const { data, isLoading, fetchRepository, fetching } =
		useComposeAnalysis(composeId);
	const addMissing = api.composeHelp.addMissingEnv.useMutation();

	const rows =
		data?.state === "ok" ? [...data.env].sort((a, b) => rank(a) - rank(b)) : [];
	const missing = rows.filter((r) => r.missing);
	const envFileWarnings =
		data?.state === "ok"
			? data.warnings.filter((w) => w.kind === "env-file-missing")
			: [];

	const onAddMissing = () =>
		addMissing
			.mutateAsync({ composeId })
			.then(async ({ added }) => {
				toast.success(
					added.length
						? `Added ${added.length} ${added.length === 1 ? "variable" : "variables"}`
						: "Every variable is already set",
					{
						description: added.length
							? "Fill in the empty ones, then redeploy."
							: undefined,
					},
				);
				await Promise.all([
					utils.compose.one.invalidate({ composeId }),
					utils.composeHelp.analyze.invalidate({ composeId }),
				]);
				if (added.length) onAdded?.();
			})
			.catch((error: Error) => toast.error(error.message));

	return (
		<Card>
			<CardHeader>
				<CardTitle>Variables your Compose file uses</CardTitle>
				<CardDescription>
					Collected from ${"{…}"} references, env_file and .env.example. Dokploy
					writes the ones set above to .env next to the Compose file.
				</CardDescription>
				{canWrite && missing.length > 0 && (
					<CardAction>
						<Button onClick={onAddMissing} isLoading={addMissing.isPending}>
							<ListPlus className="size-4" />
							Add missing ({missing.length})
						</Button>
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{isLoading || !data ? (
					<LinesSkeleton lines={4} />
				) : data.state === "missing" ? (
					<EmptyState
						icon={FileSearch}
						title="Dokploy hasn't read this Compose file yet"
						description="Fetch the repository once and every variable the file reads shows up here, with its default."
						hints={[
							"Dokploy clones the repository the same way a deploy does.",
							"Defaults come from the file and from .env.example.",
							"Add missing fills them in above in one step.",
						]}
						action={
							canFetch ? (
								<Button
									size="sm"
									onClick={fetchRepository}
									isLoading={fetching}
								>
									Fetch repository
								</Button>
							) : undefined
						}
					/>
				) : data.error ? (
					<AlertBlock type="error">
						Dokploy couldn't read the Compose file: {data.error}
					</AlertBlock>
				) : rows.length === 0 ? (
					<EmptyState
						icon={Variable}
						title="This Compose file reads no variables"
						description="It doesn't use ${…} references, env_file or a .env.example, so there is nothing to fill in."
					/>
				) : (
					<>
						<Bento>
							<StatTile
								label="Used by the file"
								value={rows.length}
								hint={`${rows.filter((r) => r.from === "${}").length} referenced in the file`}
							/>
							<StatTile
								label="Set here"
								value={rows.filter((r) => r.isSet).length}
								hint="Written to .env on deploy"
							/>
							<StatTile
								label="Missing"
								value={missing.length}
								hint={
									missing.length
										? `${missing.filter((r) => r.default === undefined).length} without a default`
										: "Nothing to add"
								}
								className="col-span-2 @3xl/bento:col-span-6 @5xl/bento:col-span-6"
							/>
						</Bento>
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Variable</TableHead>
									<TableHead>Used by</TableHead>
									<TableHead>Default</TableHead>
									<TableHead className="text-right">State</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{rows.map((row) => (
									<TableRow key={row.key}>
										<TableCell>
											<div className="flex flex-col">
												<span className="font-mono text-[13px]">{row.key}</span>
												<span className="text-xs text-muted-foreground">
													{SOURCE[row.from]}
												</span>
											</div>
										</TableCell>
										<TableCell className="text-[13px] text-muted-foreground">
											{row.services.length ? row.services.join(", ") : "—"}
										</TableCell>
										<TableCell className="max-w-[16rem] truncate font-mono text-[13px] text-muted-foreground">
											{row.default === undefined
												? "—"
												: row.default === ""
													? '""'
													: row.default}
										</TableCell>
										<TableCell className="text-right">
											<StateBadge row={row} />
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
						<ComposeWarnings warnings={envFileWarnings} title="Env files" />
					</>
				)}
			</CardContent>
		</Card>
	);
};
