import { ArrowRight, Globe, Lock } from "lucide-react";
import { useState } from "react";
import { EmptyState, Tile } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Input } from "~/components/ui/input";
import { api } from "~/utils/api";
import {
	Chip,
	Highlight,
	NotOffered,
	type Overview,
	useNetworkScope,
} from "./network-shared";

const STATUS_LABEL: Record<
	string,
	{ label: string; variant: "yellow" | "red" }
> = {
	pending: { label: "setting up", variant: "yellow" },
	certificate_pending: { label: "waiting for certificate", variant: "yellow" },
	tunnel_not_created: { label: "no tunnel yet", variant: "yellow" },
	certificate_failed: { label: "certificate failed", variant: "red" },
	error: { label: "error", variant: "red" },
};

/** Services NetBird's reverse proxy publishes on a domain, and what each forwards to. */
export const PublishedTile = ({ overview }: { overview: Overview }) => {
	const { data, isPending, error } = api.secureNetwork.proxies.useQuery(
		useNetworkScope(),
	);
	const [query, setQuery] = useState("");
	const items = data?.items ?? [];
	const needle = query.trim().toLowerCase();
	const shown = needle
		? items.filter(
				(item) =>
					item.domain.toLowerCase().includes(needle) ||
					item.targets.some((target) =>
						`${target.host ?? ""}:${target.port} ${target.peerName ?? ""}`
							.toLowerCase()
							.includes(needle),
					),
			)
		: items;
	return (
		<Tile
			span={12}
			title="Published services"
			description="Domains NetBird's reverse proxy serves, and the address behind each. Previews and a service's Domains tab use them when the address is one of its containers."
		>
			{error && <p className="text-sm text-destructive">{error.message}</p>}
			{isPending ? (
				<ListSkeleton columns={3} />
			) : !data?.offered ? (
				<NotOffered what="a reverse proxy" kind={overview.provider.kind} />
			) : items.length === 0 ? (
				<EmptyState
					icon={Globe}
					title="Nothing published"
					description="Services you publish with NetBird's reverse proxy show up here with the address they forward to."
					hints={[
						"In the NetBird dashboard, open Reverse proxy and add a service",
						"Point its target at this server and the port the app listens on",
					]}
				/>
			) : (
				<div className="flex flex-col gap-3">
					{items.length > 5 && (
						<Input
							placeholder="Search by domain or target"
							aria-label="Search published services"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							className="max-w-xs"
						/>
					)}
					{shown.length === 0 ? (
						<p className="py-6 text-center text-sm text-muted-foreground">
							No published service matches “{query.trim()}”.
						</p>
					) : (
						<ul className="flex flex-col">
							{shown.map((item) => {
								const status = item.status
									? STATUS_LABEL[item.status]
									: undefined;
								return (
									<li
										key={item.id}
										className="t-route flex flex-wrap items-center gap-3 border-b border-border/50 py-2.5 last:border-b-0"
									>
										<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
											{item.gated || item.private ? (
												<Lock className="size-4" aria-hidden />
											) : (
												<Globe className="size-4" aria-hidden />
											)}
										</span>
										<div className="flex min-w-0 flex-1 flex-col">
											<span className="flex min-w-0 items-center gap-2 text-sm font-medium">
												<a
													href={`https://${item.domain}`}
													target="_blank"
													rel="noreferrer"
													className="truncate font-mono text-[13px] underline-offset-2 hover:underline focus-visible:underline"
												>
													<Highlight text={item.domain} query={query.trim()} />
												</a>
												{!item.enabled && <Badge variant="outline">off</Badge>}
												{item.private && (
													<Badge variant="blue">mesh only</Badge>
												)}
												{item.gated && <Badge variant="outline">sign-in</Badge>}
												{status && (
													<Badge variant={status.variant}>{status.label}</Badge>
												)}
											</span>
											<span className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground">
												<ArrowRight className="size-3 shrink-0" aria-hidden />
												{item.targets.length === 0
													? "No target"
													: item.targets.map((target) => (
															<Chip
																key={`${target.host}:${target.port}:${target.path ?? ""}`}
															>
																{target.protocol}://{target.host ?? "?"}:
																{target.port}
																{target.path && target.path !== "/"
																	? target.path
																	: ""}
																{target.peerName ? ` · ${target.peerName}` : ""}
															</Chip>
														))}
											</span>
										</div>
									</li>
								);
							})}
						</ul>
					)}
				</div>
			)}
		</Tile>
	);
};
