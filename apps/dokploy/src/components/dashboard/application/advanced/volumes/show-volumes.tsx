import { Package, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { InfoTooltip } from "~/components/shared/info-tooltip";
import { EmptyState } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { usePermissions } from "~/hooks/use-permissions";
import { api } from "~/utils/api";
import type { ServiceType } from "../show-resources";
import { AddVolumes } from "./add-volumes";
import { UpdateVolume } from "./update-volume";

interface Props {
	id: string;
	type: ServiceType | "compose";
}

export const ShowVolumes = ({ id, type }: Props) => {
	const { data: permissions } = usePermissions();
	const canRead = permissions?.volume.read ?? false;
	const canCreate = permissions?.volume.create ?? false;
	const canDelete = permissions?.volume.delete ?? false;

	const queryMap = {
		application: () =>
			api.application.one.useQuery({ applicationId: id }, { enabled: !!id }),
		compose: () =>
			api.compose.one.useQuery({ composeId: id }, { enabled: !!id }),
		libsql: () => api.libsql.one.useQuery({ libsqlId: id }, { enabled: !!id }),
		mariadb: () =>
			api.mariadb.one.useQuery({ mariadbId: id }, { enabled: !!id }),
		mongo: () => api.mongo.one.useQuery({ mongoId: id }, { enabled: !!id }),
		mysql: () => api.mysql.one.useQuery({ mysqlId: id }, { enabled: !!id }),
		postgres: () =>
			api.postgres.one.useQuery({ postgresId: id }, { enabled: !!id }),
		redis: () => api.redis.one.useQuery({ redisId: id }, { enabled: !!id }),
	};
	const { data, refetch } = queryMap[type]
		? queryMap[type]()
		: api.mongo.one.useQuery({ mongoId: id }, { enabled: !!id });
	const { mutateAsync: deleteVolume, isPending: isRemoving } =
		api.mounts.remove.useMutation();

	// After the hooks: permissions arrive after the first render, and an early
	// return above them changed the hook count between renders.
	if (!canRead) return null;

	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					Volumes
					<InfoTooltip content="Redeploy after adding, editing or deleting a mount to apply it." />
				</CardTitle>
				<CardDescription>
					Persist data across deploys with volumes, bind mounts and files.
				</CardDescription>
				<CardAction>
					{canCreate && data && data?.mounts.length > 0 && (
						<AddVolumes serviceId={id} refetch={refetch} serviceType={type}>
							Add volume
						</AddVolumes>
					)}
				</CardAction>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{data?.mounts.length === 0 ? (
					<EmptyState
						icon={Package}
						title="No volumes or mounts"
						description="Mount a volume, a host path or a file to keep data across deploys."
						action={
							canCreate ? (
								<AddVolumes serviceId={id} refetch={refetch} serviceType={type}>
									Add volume
								</AddVolumes>
							) : undefined
						}
					/>
				) : (
					<div className="flex flex-col">
						<div className="grid grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,1fr)_5rem] gap-4 border-b border-border/70 pb-2 text-xs font-medium text-muted-foreground">
							<span>Type</span>
							<span>Source</span>
							<span>Mount path</span>
							<span className="sr-only">Actions</span>
						</div>
						<div className="flex flex-col divide-y divide-border/70">
							{data?.mounts.map((mount) => (
								<div
									key={mount.mountId}
									className="grid grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,1fr)_5rem] items-center gap-4 py-2.5"
								>
									<span className="text-xs font-medium uppercase text-muted-foreground">
										{mount.type}
									</span>
									<div className="flex min-w-0 flex-col gap-0.5">
										<span className="truncate font-mono text-[13px]">
											{mount.type === "volume"
												? mount.volumeName
												: mount.type === "bind"
													? mount.hostPath
													: mount.filePath}
										</span>
										{mount.type === "file" && mount.content && (
											<span className="line-clamp-2 font-mono text-xs whitespace-break-spaces text-muted-foreground">
												{mount.content}
											</span>
										)}
									</div>
									<span className="truncate font-mono text-[13px]">
										{mount.mountPath}
									</span>
									<div className="flex flex-row justify-end gap-1">
										{canCreate && (
											<UpdateVolume
												mountId={mount.mountId}
												type={mount.type}
												refetch={refetch}
												serviceType={type}
											/>
										)}
										{canDelete && (
											<DialogAction
												title="Delete volume"
												description="Are you sure you want to delete this volume?"
												type="destructive"
												onClick={async () => {
													await deleteVolume({
														mountId: mount.mountId,
													})
														.then(() => {
															refetch();
															toast.success("Volume deleted successfully");
														})
														.catch(() => {
															toast.error("Error deleting volume");
														});
												}}
											>
												<Button
													variant="ghost"
													size="icon"
													className="hover:text-destructive"
													aria-label="Delete mount"
													isLoading={isRemoving}
												>
													<Trash2 className="size-4" />
												</Button>
											</DialogAction>
										)}
									</div>
								</div>
							))}
						</div>
					</div>
				)}
			</CardContent>
		</Card>
	);
};
