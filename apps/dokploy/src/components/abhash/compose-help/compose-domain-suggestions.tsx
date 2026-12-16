import { FileSearch, GlobeIcon, RefreshCw, ServerCog } from "lucide-react";
import { AddDomain } from "~/components/dashboard/application/domains/handle-domain";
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
import { usePermissions } from "~/hooks/use-permissions";
import { api } from "~/utils/api";
import { ComposeWarnings } from "./compose-warnings";
import { useComposeAnalysis } from "./use-compose-analysis";

const describeService = (service: {
	image?: string;
	build?: { context: string };
}) =>
	service.image ??
	(service.build ? `built from ${service.build.context}` : "no image");

export const ComposeDomainSuggestions = ({
	composeId,
}: {
	composeId: string;
}) => {
	const { data: permissions } = usePermissions();
	const canCreate = permissions?.domain.create ?? false;
	const canFetch = permissions?.service.create ?? false;
	const { data, isLoading, fetchRepository, fetching } =
		useComposeAnalysis(composeId);

	const { data: existing } = api.domain.byComposeId.useQuery({ composeId });
	const hostFor = (serviceName: string) =>
		existing?.find((d) => d.serviceName === serviceName)?.host;

	const ok = data?.state === "ok" ? data : null;
	const httpNames = new Set(ok?.domains.map((d) => d.service));
	const others = ok?.services.filter((s) => !httpNames.has(s.name)) ?? [];
	const domainWarnings =
		ok?.warnings.filter((w) => w.kind !== "env-file-missing") ?? [];

	return (
		<Card>
			<CardHeader>
				<CardTitle>Suggested from your Compose file</CardTitle>
				<CardDescription>
					Services that answer web requests, with the port each one listens on.
					Dokploy routes the domain to it and leaves the file as it is.
				</CardDescription>
				{data && data.sourceType !== "raw" && canFetch && (
					<CardAction>
						<Button
							variant="outline"
							size="sm"
							onClick={fetchRepository}
							isLoading={fetching}
						>
							<RefreshCw className="size-4" />
							Fetch again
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
						description="Fetch the repository once and the services that serve web traffic show up here, each with its port."
						hints={[
							"Dokploy clones the repository the same way a deploy does.",
							"Nothing is deployed and the file isn't changed.",
							"Databases and workers are left out; they don't need a domain.",
						]}
						action={
							canFetch ? (
								<Button
									size="sm"
									onClick={fetchRepository}
									isLoading={fetching}
								>
									<RefreshCw className="size-4" />
									Fetch repository
								</Button>
							) : undefined
						}
					/>
				) : data.error ? (
					<AlertBlock type="error">
						Dokploy couldn't read the Compose file: {data.error}
					</AlertBlock>
				) : (
					<>
						<Bento>
							<StatTile
								label="Services"
								value={data.services.length}
								hint={
									data.include.length
										? `Plus ${data.include.length} included ${data.include.length === 1 ? "file" : "files"}`
										: "In the Compose file"
								}
							/>
							<StatTile
								label="Serve web traffic"
								value={data.domains.length}
								hint={`${data.domains.filter((d) => hostFor(d.serviceName)).length} with a domain`}
							/>
							<StatTile
								label="Before you deploy"
								value={domainWarnings.length}
								hint={
									domainWarnings.length ? "Listed below" : "Nothing to change"
								}
								className="col-span-2 @3xl/bento:col-span-6 @5xl/bento:col-span-6"
							/>
						</Bento>
						{data.domains.length === 0 ? (
							<EmptyState
								icon={ServerCog}
								title="No web services found"
								description="None of the services publish or expose a web port. Add ports or expose to the one that serves HTTP, or add a domain by hand above."
							/>
						) : (
							<ul className="flex flex-col gap-2">
								{data.domains.map((domain) => {
									const host = hostFor(domain.serviceName);
									return (
										<li
											key={domain.service}
											className="flex flex-wrap items-center gap-3 rounded-lg border border-border/60 bg-muted/30 px-3 py-2.5 transition-[border-color,transform] duration-100 hover:-translate-y-px hover:border-border"
										>
											<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400">
												<GlobeIcon className="size-4" aria-hidden />
											</span>
											<div className="flex min-w-0 flex-1 flex-col gap-0.5">
												<p className="flex flex-wrap items-center gap-2 text-sm font-medium">
													<span className="font-mono">{domain.service}</span>
													<span className="text-muted-foreground tabular-nums">
														port {domain.port}
													</span>
												</p>
												<p className="truncate text-[13px] text-muted-foreground">
													{host ??
														(domain.previewHost
															? `${domain.reason} · ${domain.previewHost}`
															: domain.reason)}
												</p>
											</div>
											{host ? (
												<Badge variant="green" className="h-5 px-2">
													Has a domain
												</Badge>
											) : (
												canCreate && (
													<AddDomain
														id={composeId}
														type="compose"
														defaults={{
															serviceName: domain.serviceName,
															port: domain.port,
															hostLabel: domain.hostLabel,
														}}
													>
														<Button size="sm" variant="outline">
															<GlobeIcon className="size-4" />
															Add domain
														</Button>
													</AddDomain>
												)
											)}
										</li>
									);
								})}
							</ul>
						)}
						{others.length > 0 && (
							<p className="text-[13px] leading-5 text-muted-foreground">
								No domain for{" "}
								{others.map((s, index) => (
									<span key={s.name}>
										{index > 0 && ", "}
										<span className="font-mono text-foreground">{s.name}</span>{" "}
										({describeService(s)}
										{s.profiles.length
											? `, profile ${s.profiles.join(", ")}`
											: ""}
										)
									</span>
								))}
								. They talk to the others inside the project.
							</p>
						)}
						<ComposeWarnings warnings={domainWarnings} />
					</>
				)}
			</CardContent>
		</Card>
	);
};
