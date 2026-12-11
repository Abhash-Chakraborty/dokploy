import { ArrowRightLeft, MoreHorizontal, PenLine, Trash2 } from "lucide-react";
import { useState } from "react";
import { UpdateApplication } from "~/components/dashboard/application/update-application";
import { DeleteService } from "~/components/dashboard/compose/delete-service";
import { UpdateCompose } from "~/components/dashboard/compose/update-compose";
import { UpdateLibsql } from "~/components/dashboard/libsql/update-libsql";
import { UpdateMariadb } from "~/components/dashboard/mariadb/update-mariadb";
import { UpdateMongo } from "~/components/dashboard/mongo/update-mongo";
import { UpdateMysql } from "~/components/dashboard/mysql/update-mysql";
import { UpdatePostgres } from "~/components/dashboard/postgres/update-postgres";
import { UpdateRedis } from "~/components/dashboard/redis/update-redis";
import { TransferService } from "~/components/dashboard/shared/transfer-service";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { api } from "~/utils/api";

export type ServiceKind =
	| "application"
	| "compose"
	| "postgres"
	| "mysql"
	| "mariadb"
	| "mongo"
	| "redis"
	| "libsql";

interface Props {
	id: string;
	type: ServiceKind;
	serverId?: string | null;
}

type Open = { open: boolean; onOpenChange: (open: boolean) => void };

function RenameDialog({
	id,
	type,
	...open
}: { id: string; type: ServiceKind } & Open) {
	switch (type) {
		case "application":
			return <UpdateApplication applicationId={id} {...open} />;
		case "compose":
			return <UpdateCompose composeId={id} {...open} />;
		case "postgres":
			return <UpdatePostgres postgresId={id} {...open} />;
		case "mysql":
			return <UpdateMysql mysqlId={id} {...open} />;
		case "mariadb":
			return <UpdateMariadb mariadbId={id} {...open} />;
		case "mongo":
			return <UpdateMongo mongoId={id} {...open} />;
		case "redis":
			return <UpdateRedis redisId={id} {...open} />;
		case "libsql":
			return <UpdateLibsql libsqlId={id} {...open} />;
	}
}

export function ServiceMenu({ id, type, serverId }: Props) {
	const { data: permissions } = api.user.getPermissions.useQuery();
	const [dialog, setDialog] = useState<"rename" | "move" | "delete" | null>(
		null,
	);
	const canEdit = !!permissions?.service.create;
	const canDelete = !!permissions?.service.delete;
	if (!canEdit && !canDelete) return null;

	const openProps = (name: "rename" | "move" | "delete"): Open => ({
		open: dialog === name,
		onOpenChange: (open) => setDialog(open ? name : null),
	});

	return (
		<>
			<DropdownMenu modal={false}>
				<DropdownMenuTrigger asChild>
					<Button variant="ghost" size="icon" aria-label="Service actions">
						<MoreHorizontal className="size-4" />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-52">
					{canEdit && (
						<DropdownMenuItem onSelect={() => setDialog("rename")}>
							<PenLine className="size-4" />
							Rename
						</DropdownMenuItem>
					)}
					{canEdit && (
						<DropdownMenuItem onSelect={() => setDialog("move")}>
							<ArrowRightLeft className="size-4" />
							Move to another server
						</DropdownMenuItem>
					)}
					{canDelete && (
						<>
							{canEdit && <DropdownMenuSeparator />}
							<DropdownMenuItem
								variant="destructive"
								onSelect={() => setDialog("delete")}
							>
								<Trash2 className="size-4" />
								Delete
							</DropdownMenuItem>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			{canEdit && <RenameDialog id={id} type={type} {...openProps("rename")} />}
			{canEdit && (
				<TransferService
					id={id}
					type={type}
					serverId={serverId}
					{...openProps("move")}
				/>
			)}
			{canDelete && (
				<DeleteService id={id} type={type} {...openProps("delete")} />
			)}
		</>
	);
}
