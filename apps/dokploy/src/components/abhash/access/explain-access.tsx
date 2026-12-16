import { useState } from "react";
import { Badge } from "~/components/ui/badge";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api } from "~/utils/api";

/** Shows what a member can do on a chosen project, environment, service, server or git provider, and why. */
export const ExplainAccess = ({ userId }: { userId: string }) => {
	const { data: scopes } = api.access.scopes.useQuery();
	const [target, setTarget] = useState("");
	const [scopeType, scopeId] = target.split(":") as [
		"project" | "environment" | "service" | "server" | "gitProvider",
		string,
	];
	const { data, isFetching } = api.access.explain.useQuery(
		{ userId, scopeType, scopeId },
		{ enabled: !!scopeId },
	);

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-col gap-1.5">
				<Label>Check effective access on</Label>
				<Select value={target} onValueChange={setTarget}>
					<SelectTrigger>
						<SelectValue placeholder="Choose a project, service or server" />
					</SelectTrigger>
					<SelectContent>
						{scopes?.projects.map((p) => (
							<SelectGroup key={p.id}>
								<SelectLabel>{p.name}</SelectLabel>
								<SelectItem value={`project:${p.id}`}>Whole project</SelectItem>
								{p.environments.map((e) => (
									<div key={e.id}>
										<SelectItem value={`environment:${e.id}`}>
											{e.name}
										</SelectItem>
										{e.services.map((s) => (
											<SelectItem key={s.id} value={`service:${s.id}`}>
												<span className="pl-4">
													{e.name} / {s.name}
												</span>
											</SelectItem>
										))}
									</div>
								))}
							</SelectGroup>
						))}
						{!!scopes?.servers.length && (
							<SelectGroup>
								<SelectLabel>Servers</SelectLabel>
								{scopes.servers.map((s) => (
									<SelectItem key={s.id} value={`server:${s.id}`}>
										{s.name}
										{s.reserved && " (reserved)"}
									</SelectItem>
								))}
							</SelectGroup>
						)}
						{!!scopes?.gitProviders.length && (
							<SelectGroup>
								<SelectLabel>Git connections</SelectLabel>
								{scopes.gitProviders.map((g) => (
									<SelectItem key={g.id} value={`gitProvider:${g.id}`}>
										{g.name} ({g.type})
									</SelectItem>
								))}
							</SelectGroup>
						)}
					</SelectContent>
				</Select>
			</div>

			{scopeId && (
				<div className="rounded-md bg-muted/40">
					{isFetching ? (
						<p className="p-3 text-sm text-muted-foreground">Checking…</p>
					) : !data ? (
						<p className="p-3 text-sm text-muted-foreground">Not a member.</p>
					) : data.privileged ? (
						<p className="p-3 text-sm">
							As organization <strong>{data.role}</strong>, this member can do
							everything here.
						</p>
					) : data.use ? (
						<div className="flex flex-col gap-2 p-3">
							<div className="flex flex-wrap items-center gap-2">
								<Badge variant={data.use.usable ? "green" : "outline"}>
									{data.use.usable ? "Can use" : "Can't use"}
								</Badge>
								{data.use.reserved && <Badge variant="blue">Reserved</Badge>}
							</div>
							{data.use.via.length > 0 ? (
								<ul className="flex flex-col gap-0.5 text-sm">
									{data.use.via.map((line) => (
										<li key={line}>Through {line}</li>
									))}
								</ul>
							) : (
								<p className="text-sm text-muted-foreground">
									{scopeType === "server"
										? "No grant on this server, and no grant on all projects that includes servers."
										: "No grant on this connection, and no grant on all projects that includes git providers."}
								</p>
							)}
							{data.use.ignored.map((line) => (
								<p key={line} className="text-xs text-muted-foreground">
									Not counted: {line}
								</p>
							))}
						</div>
					) : Object.keys(data.grants).length === 0 ? (
						<p className="p-3 text-sm">No access here.</p>
					) : (
						<ul className="divide-y">
							{Object.entries(data.grants).map(([resource, actions]) => (
								<li key={resource} className="flex flex-col gap-1 px-3 py-2">
									<span className="text-sm font-medium">{resource}</span>
									<div className="flex flex-wrap gap-1">
										{actions.map((a) => (
											<Badge
												key={a.action}
												variant="outline"
												title={a.via.join("\n")}
											>
												{a.action}
											</Badge>
										))}
									</div>
								</li>
							))}
						</ul>
					)}
				</div>
			)}
		</div>
	);
};
