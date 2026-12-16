import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { useServiceRegistries } from "~/components/dashboard/application/advanced/use-service-registries";
import { AlertBlock } from "~/components/shared/alert-block";
import { InfoTooltip } from "~/components/shared/info-tooltip";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import {
	Form,
	FormControl,
	FormDescription,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "~/components/ui/form";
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

interface Props {
	applicationId: string;
}

const HOST = "__host__";
const AUTO = "__auto__";

const schema = z
	.object({
		buildServerId: z.string().optional(),
		buildRegistryId: z.string().optional(),
		deploysOnHost: z.boolean(),
	})
	.refine(
		(data) => {
			const server = data.buildServerId || "none";
			const hasRegistry =
				!!data.buildRegistryId && data.buildRegistryId !== "none";
			// The host building for an app that also runs on the host needs no
			// registry; every other move between servers does.
			if (server === HOST && data.deploysOnHost) return true;
			if (server === "none") return !hasRegistry;
			return hasRegistry;
		},
		{
			message:
				"Pick a registry to carry the image from the build server, or set both to None",
			path: ["buildServerId"],
		},
	);

type Schema = z.infer<typeof schema>;

export const ShowBuildServer = ({ applicationId }: Props) => {
	const { data, refetch } = api.application.one.useQuery(
		{ applicationId },
		{ enabled: !!applicationId },
	);
	const { data: buildServers } = api.server.buildServers.useQuery();
	const { data: registries } = useServiceRegistries(applicationId);

	const { mutateAsync, isPending } = api.application.update.useMutation();

	const form = useForm<Schema>({
		defaultValues: {
			buildServerId: "",
			buildRegistryId: "",
			deploysOnHost: false,
		},
		resolver: zodResolver(schema),
	});

	useEffect(() => {
		if (data) {
			form.reset({
				buildServerId:
					data.buildPlacement === "host"
						? HOST
						: data.buildPlacement === "auto"
							? AUTO
							: data.buildServerId || "",
				buildRegistryId: data.buildRegistryId || "",
				deploysOnHost: !data.serverId,
			});
		}
	}, [form, form.reset, data]);

	const onSubmit = async (formData: Schema) => {
		const choice = formData.buildServerId || "none";
		await mutateAsync({
			applicationId,
			buildPlacement:
				choice === HOST ? "host" : choice === AUTO ? "auto" : null,
			buildServerId:
				choice === "none" || choice === HOST || choice === AUTO ? null : choice,
			buildRegistryId:
				formData?.buildRegistryId === "none" || !formData?.buildRegistryId
					? null
					: formData?.buildRegistryId,
		})
			.then(async () => {
				toast.success("Build Server Settings Updated");
				await refetch();
			})
			.catch(() => {
				toast.error("Error updating build server settings");
			});
	};

	return (
		<Card span={6}>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					Build server
					<InfoTooltip
						content={
							<div className="space-y-1.5">
								<p>
									A build server builds the image and pushes it to the registry;
									the deployment server then pulls it. Pick both or neither.
								</p>
								<p>
									The pull happens after the build, so it is not in the build
									log. Watch the Logs tab to see the container start.
								</p>
							</div>
						}
					/>
				</CardTitle>
				<CardDescription>
					Build the image on another server and push it to a registry.
				</CardDescription>
			</CardHeader>
			<CardContent className="@container flex flex-col gap-4">
				{!registries || registries.length === 0 ? (
					<AlertBlock type="warning">
						Build servers need at least one{" "}
						<Link
							to="/dashboard/settings/registry"
							className="text-primary underline"
						>
							registry
						</Link>
						.
					</AlertBlock>
				) : null}

				<Form {...form}>
					<form
						onSubmit={form.handleSubmit(onSubmit)}
						className="grid w-full gap-4 @lg:grid-cols-2"
					>
						<FormField
							control={form.control}
							name="buildServerId"
							render={({ field }) => (
								<FormItem>
									<FormLabel>Build server</FormLabel>
									<Select
										onValueChange={(value) => {
											field.onChange(value);
											// If setting to "none", also reset build registry to "none"
											if (value === "none") {
												form.setValue("buildRegistryId", "none");
											}
										}}
										value={field.value || "none"}
									>
										<FormControl>
											<SelectTrigger>
												<SelectValue placeholder="Select a build server" />
											</SelectTrigger>
										</FormControl>
										<SelectContent>
											<SelectGroup>
												<SelectItem value="none">
													<span className="flex items-center gap-2">
														<span>None: build where it deploys</span>
													</span>
												</SelectItem>
												<SelectItem value={HOST}>
													This server (Dokploy host)
												</SelectItem>
												<SelectItem value={AUTO}>
													Least busy build server
												</SelectItem>
												{buildServers?.map((server) => (
													<SelectItem
														key={server.serverId}
														value={server.serverId}
													>
														<span className="flex items-center gap-2 justify-between w-full">
															<span>{server.name}</span>
															<span className="text-muted-foreground text-xs">
																{server.ipAddress}
															</span>
														</span>
													</SelectItem>
												))}
												<SelectLabel>
													Build servers ({buildServers?.length || 0})
												</SelectLabel>
											</SelectGroup>
										</SelectContent>
									</Select>
									<FormDescription>
										{field.value === AUTO
											? "Each build goes to the build server with the most room, this one included, and waits if all of them are full."
											: field.value === HOST
												? "Builds on the machine Dokploy runs on, without SSH."
												: "Builds this application instead of the deployment server."}
									</FormDescription>
									<FormMessage />
								</FormItem>
							)}
						/>

						<FormField
							control={form.control}
							name="buildRegistryId"
							render={({ field }) => (
								<FormItem>
									<FormLabel>Build registry</FormLabel>
									<Select
										onValueChange={(value) => {
											field.onChange(value);
											// If setting to "none", also reset build server to "none"
											if (value === "none") {
												form.setValue("buildServerId", "none");
											}
										}}
										value={field.value || "none"}
									>
										<FormControl>
											<SelectTrigger>
												<SelectValue placeholder="Select a registry" />
											</SelectTrigger>
										</FormControl>
										<SelectContent>
											<SelectGroup>
												<SelectItem value="none">
													<span className="flex items-center gap-2">
														<span>None</span>
													</span>
												</SelectItem>
												{registries?.map((registry) => (
													<SelectItem
														key={registry.registryId}
														value={registry.registryId}
													>
														{registry.registryName}
													</SelectItem>
												))}
												<SelectLabel>
													Registries ({registries?.length || 0})
												</SelectLabel>
											</SelectGroup>
										</SelectContent>
									</Select>
									<FormDescription>
										Where the build server pushes the image.
									</FormDescription>
									<FormMessage />
								</FormItem>
							)}
						/>

						<div className="flex flex-wrap items-center gap-2 pt-2 @lg:col-span-2">
							<Button isLoading={isPending} type="submit">
								Save
							</Button>
						</div>
					</form>
				</Form>
			</CardContent>
		</Card>
	);
};
