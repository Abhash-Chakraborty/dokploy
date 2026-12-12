import { shortId } from "@dokploy/server/utils/docker/container-disk";
import {
	type AppGroupKind,
	appGroupOf,
	groupByApp,
} from "@dokploy/server/utils/docker/container-groups";
import { flexRender, type Row, type Table } from "@tanstack/react-table";
import { ChevronRight } from "lucide-react";
import { Fragment, useState } from "react";
import { Badge } from "~/components/ui/badge";
import {
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
	Table as UiTable,
} from "~/components/ui/table";
import { cn } from "~/lib/utils";
import { type ContainersTableMeta, DiskSize } from "./disk-size";
import type { Container } from "./show-containers";

const OTHER = "\u0000other";

const KIND_LABEL: Record<AppGroupKind, string> = {
	compose: "Compose",
	stack: "Stack",
	service: "Service",
};

type Group = {
	key: string;
	kind: AppGroupKind | null;
	rows: Row<Container>[];
};

/**
 * The containers table grouped by application: one row per compose project,
 * stack or Dokploy service that opens to the same rows the list shows.
 * Filtering and sorting come from the table, so both views agree.
 */
export const GroupedContainers = ({
	table,
	filtering,
}: {
	table: Table<Container>;
	/** Open every group while a filter is typed, so matches are visible. */
	filtering: boolean;
}) => {
	const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
	const meta = table.options.meta as ContainersTableMeta | undefined;
	const rows = table.getPrePaginationRowModel().rows;
	const { groups, rest } = groupByApp(rows, (row) => appGroupOf(row.original));
	const all: Group[] = [
		...groups.map((group) => ({ ...group, rows: group.items })),
		...(rest.length > 0 ? [{ key: OTHER, kind: null, rows: rest }] : []),
	];
	const visible = table.getVisibleLeafColumns();
	const columnCount = visible.length;
	// The group's disk total sits under the Disk column when it is shown. When
	// Disk is the first visible column, the total leads and the label follows.
	const diskIndex = visible.findIndex((column) => column.id === "disk");
	const diskFirst = diskIndex === 0;
	const leadSpan =
		diskIndex > 0 ? diskIndex : diskFirst ? columnCount - 1 : columnCount;

	const toggle = (key: string) =>
		setOpen((current) => {
			const next = new Set(current);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});

	return (
		<div className="overflow-hidden rounded-lg border border-border">
			<UiTable>
				<TableHeader>
					{table.getHeaderGroups().map((headerGroup) => (
						<TableRow key={headerGroup.id}>
							{headerGroup.headers.map((header) => (
								<TableHead key={header.id}>
									{header.isPlaceholder
										? null
										: flexRender(
												header.column.columnDef.header,
												header.getContext(),
											)}
								</TableHead>
							))}
						</TableRow>
					))}
				</TableHeader>
				<TableBody>
					{all.length === 0 ? (
						<TableRow>
							<TableCell
								colSpan={columnCount}
								className="h-24 text-center text-muted-foreground"
							>
								No containers match the filter.
							</TableCell>
						</TableRow>
					) : (
						all.map((group) => {
							const isOpen = filtering || open.has(group.key);
							const running = group.rows.filter(
								(row) => row.original.state === "running",
							).length;
							const name = group.key === OTHER ? "Other" : group.key;
							const diskCell = (
								<TableCell>
									<DiskSize
										meta={meta}
										disks={group.rows.map(
											(row) => meta?.disk?.[shortId(row.original.containerId)],
										)}
									/>
								</TableCell>
							);
							return (
								<Fragment key={group.key}>
									<TableRow className="bg-muted/30 hover:bg-muted/50">
										{diskFirst && diskCell}
										<TableCell colSpan={leadSpan}>
											<button
												type="button"
												onClick={() => toggle(group.key)}
												aria-expanded={isOpen}
												className="flex w-full cursor-pointer items-center gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
											>
												<ChevronRight
													className={cn(
														"size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
														isOpen && "rotate-90",
													)}
													aria-hidden
												/>
												<span className="truncate font-medium">{name}</span>
												{group.kind ? (
													<Badge variant="secondary">
														{KIND_LABEL[group.kind]}
													</Badge>
												) : (
													<span className="text-xs text-muted-foreground">
														Not part of an app
													</span>
												)}
												<span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
													{group.rows.length}{" "}
													{group.rows.length === 1 ? "container" : "containers"}
													, {running}/{group.rows.length} running
												</span>
											</button>
										</TableCell>
										{diskIndex > 0 && diskCell}
										{diskIndex > 0 && columnCount - diskIndex - 1 > 0 && (
											<TableCell colSpan={columnCount - diskIndex - 1} />
										)}
									</TableRow>
									{isOpen &&
										group.rows.map((row) => (
											<TableRow key={row.id}>
												{row.getVisibleCells().map((cell, index) => (
													<TableCell
														key={cell.id}
														className={index === 0 ? "pl-10" : undefined}
													>
														{flexRender(
															cell.column.columnDef.cell,
															cell.getContext(),
														)}
													</TableCell>
												))}
											</TableRow>
										))}
								</Fragment>
							);
						})
					)}
				</TableBody>
			</UiTable>
		</div>
	);
};
