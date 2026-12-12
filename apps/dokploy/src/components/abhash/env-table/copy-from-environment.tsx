import { CopyIcon } from "lucide-react";
import { Fragment } from "react";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Skeleton } from "~/components/ui/skeleton";
import { api } from "~/utils/api";
import type { RevealTargetType } from "./use-env-reveal";

export type CopySource = {
	projectId: string;
	environmentId: string;
	target: RevealTargetType;
};

type Choice = { id: string; name: string };

const serviceLists = {
	application: ["applications", "applicationId"],
	compose: ["compose", "composeId"],
	postgres: ["postgres", "postgresId"],
	mysql: ["mysql", "mysqlId"],
	mariadb: ["mariadb", "mariadbId"],
	mongo: ["mongo", "mongoId"],
	redis: ["redis", "redisId"],
	libsql: ["libsql", "libsqlId"],
} as const;

const choicesFor = (
	environment: Record<string, unknown>,
	target: RevealTargetType,
): Choice[] => {
	if (target === "environment") {
		return [
			{
				id: environment.environmentId as string,
				name: "Shared environment variables",
			},
		];
	}
	if (target === "project") return [];
	const [list, idKey] = serviceLists[target];
	const services = (environment[list] ?? []) as Record<string, unknown>[];
	return services.map((service) => ({
		id: service[idKey] as string,
		name: service.name as string,
	}));
};

export const CopyFromEnvironment = ({
	source,
	disabled,
	onPick,
}: {
	source: CopySource;
	disabled?: boolean;
	onPick: (id: string, label: string) => void;
}) => {
	const { data, isLoading } = api.environment.byProjectId.useQuery(
		{ projectId: source.projectId },
		{ enabled: !!source.projectId },
	);
	const groups = (data ?? [])
		.filter((environment) => environment.environmentId !== source.environmentId)
		.map((environment) => ({
			name: environment.name,
			choices: choicesFor(
				environment as unknown as Record<string, unknown>,
				source.target,
			),
		}))
		.filter((group) => group.choices.length > 0);

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button type="button" variant="outline" size="sm" disabled={disabled}>
					<CopyIcon className="size-3.5" />
					Copy from another environment
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-72">
				{isLoading ? (
					<div className="flex flex-col gap-2 p-2">
						<Skeleton className="h-4 w-24" />
						<Skeleton className="h-7 w-full" />
						<Skeleton className="h-7 w-full" />
					</div>
				) : groups.length === 0 ? (
					<p className="px-2 py-3 text-muted-foreground text-sm">
						{source.target === "environment"
							? "This project has no other environments yet."
							: "No service of this type in your other environments."}
					</p>
				) : (
					groups.map((group, index) => (
						<Fragment key={group.name}>
							{index > 0 && <DropdownMenuSeparator />}
							<DropdownMenuLabel className="text-muted-foreground text-xs">
								{group.name}
							</DropdownMenuLabel>
							{group.choices.map((choice) => (
								<DropdownMenuItem
									key={choice.id}
									onSelect={() =>
										onPick(choice.id, `${group.name} / ${choice.name}`)
									}
								>
									<span className="truncate">{choice.name}</span>
								</DropdownMenuItem>
							))}
						</Fragment>
					))
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
