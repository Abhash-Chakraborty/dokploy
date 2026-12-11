import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { ArrowLeft, Skull, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ExtendSandboxTimeout } from "~/components/dashboard/sandbox/extend-sandbox-timeout";
import { SandboxConsole } from "~/components/dashboard/sandbox/sandbox-console";
import { SandboxStatusBadge } from "~/components/dashboard/sandbox/sandbox-status-badge";
import { formatExpiresIn } from "~/components/dashboard/sandbox/show-sandboxes";
import { DateTooltip } from "~/components/shared/date-tooltip";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	Bento,
	KeyValue,
	KeyValueList,
	Tile,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

export const Route = createFileRoute("/dashboard/sandboxes/$sandboxId")({
	loader: async ({ context, params }) => {
		const sandbox = await context.trpc.sandbox.one
			.fetch({ sandboxId: params.sandboxId })
			.catch(() => null);
		if (!sandbox) {
			throw redirect({ to: "/" });
		}
		return { name: sandbox.name };
	},
	head: ({ matches, loaderData }) =>
		pageTitle(matches, `Sandbox: ${loaderData?.name}`),
	component: SandboxPage,
});

const Field = ({ label, value }: { label: string; value: React.ReactNode }) => (
	<KeyValue label={label}>
		<span className="min-w-0 break-all">{value ?? "—"}</span>
	</KeyValue>
);

function SandboxPage() {
	const { sandboxId } = Route.useParams();
	const navigate = useNavigate();
	const utils = api.useUtils();
	const { data, refetch } = api.sandbox.one.useQuery(
		{ sandboxId },
		{ refetchInterval: 10_000 },
	);
	const { data: permissions } = api.user.getPermissions.useQuery();
	const { mutateAsync: kill, isPending: isKilling } =
		api.sandbox.kill.useMutation();
	const { mutateAsync: remove } = api.sandbox.remove.useMutation();
	const listHref = "/dashboard/sandboxes";
	const isRunning = data?.status === "running";

	return (
		<PageContainer className="pb-10">
			<PageHeader
				title={
					<span className="flex min-w-0 items-center gap-2">
						<span className="truncate">{data?.name}</span>
						{data && <SandboxStatusBadge status={data.status} />}
					</span>
				}
				description={
					<span className="flex flex-wrap items-center gap-x-2">
						<span className="font-mono text-xs">{data?.sandboxId}</span>
						<span>· {data?.server?.name || "Dokploy server"}</span>
					</span>
				}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						<Button asChild variant="ghost">
							<Link to={listHref}>
								<ArrowLeft className="size-4" />
								Sandboxes
							</Link>
						</Button>
						{isRunning && permissions?.sandbox.create && (
							<ExtendSandboxTimeout
								sandboxId={sandboxId}
								currentTimeoutMs={data?.timeoutMs ?? 300_000}
							/>
						)}
						{isRunning && permissions?.sandbox.create && (
							<DialogAction
								title="Kill sandbox"
								description="The container will be stopped and removed. Files inside it are lost."
								onClick={async () => {
									await kill({ sandboxId })
										.then(async () => {
											toast.success("Sandbox killed");
											await refetch();
										})
										.catch(() => toast.error("Error killing the sandbox"));
								}}
							>
								<Button variant="destructive" isLoading={isKilling}>
									<Skull className="size-4" />
									Kill
								</Button>
							</DialogAction>
						)}
						{permissions?.sandbox.delete && (
							<DialogAction
								title="Delete sandbox"
								description="Removes the sandbox record (and its container if still running)."
								onClick={async () => {
									await remove({ sandboxId })
										.then(async () => {
											toast.success("Sandbox deleted");
											await utils.sandbox.list.invalidate();
											navigate({ to: listHref });
										})
										.catch(() => toast.error("Error deleting the sandbox"));
								}}
							>
								<Button
									variant="danger"
									size="icon"
									aria-label="Delete sandbox"
								>
									<Trash2 className="size-4" />
								</Button>
							</DialogAction>
						)}
					</div>
				}
			/>
			<Bento>
				<Tile span={6} title="Container">
					<KeyValueList>
						<Field label="Image" value={data?.image} />
						<Field label="Template" value={data?.template ?? "custom"} />
						<Field label="CPU" value={`${data?.cpu} vCPU`} />
						<Field label="Memory" value={`${data?.memoryMb} MB`} />
						<Field label="PIDs limit" value={data?.pidsLimit} />
						<Field label="Network" value={data?.networkMode} />
						<Field
							label="Container"
							value={
								<span className="font-mono text-xs">
									{data?.containerId?.slice(0, 12) ?? "—"}
								</span>
							}
						/>
					</KeyValueList>
				</Tile>
				<Tile span={6} title="Runtime and lifetime">
					<KeyValueList>
						<Field label="Runtime" value={data?.runtime ?? "default"} />
						<Field label="Workdir" value={data?.workdir} />
						<Field label="User" value={data?.user ?? "image default"} />
						<Field
							label="Timeout"
							value={`${Math.round((data?.timeoutMs ?? 0) / 60_000)} min`}
						/>
						<Field
							label="Expires"
							value={data ? formatExpiresIn(data.expiresAt, data.status) : "—"}
						/>
						<Field
							label="Hard limit"
							value={
								data ? (
									<DateTooltip date={data.deadlineAt.toISOString()} />
								) : (
									"—"
								)
							}
						/>
						<Field
							label="Created"
							value={data ? <DateTooltip date={data.createdAt} /> : "—"}
						/>
					</KeyValueList>
				</Tile>
				{permissions?.sandbox.create && (
					<SandboxConsole
						sandboxId={sandboxId}
						enabled={isRunning}
						workdir={data?.workdir ?? "/"}
					/>
				)}
			</Bento>
		</PageContainer>
	);
}
