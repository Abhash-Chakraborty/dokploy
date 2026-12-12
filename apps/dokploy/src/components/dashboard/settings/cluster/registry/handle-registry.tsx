import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import {
	AlertTriangle,
	ExternalLink,
	PenBoxIcon,
	PlusIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import {
	Form,
	FormControl,
	FormDescription,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "~/components/ui/form";
import { Input } from "~/components/ui/input";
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
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

type Preset = "custom" | "ghcr";

const GHCR_TOKEN_URL =
	"https://github.com/settings/tokens/new?scopes=write:packages,read:packages&description=Dokploy";

const AddRegistrySchema = z.object({
	registryName: z.string().min(1, {
		message: "Registry name is required",
	}),
	username: z.string().min(1, {
		message: "Username is required",
	}),
	password: z.string(),
	registryUrl: z
		.string()
		.optional()
		.refine(
			(val) => {
				// If empty or undefined, skip validation (field is optional)
				if (!val || val.trim().length === 0) {
					return true;
				}
				// Validate that it's a valid hostname (no protocol, no path, optional port)
				// Valid formats: example.com, registry.example.com, [::1], example.com:5000
				// Invalid: https://example.com, example.com/path
				const trimmed = val.trim();
				// Check for protocol or path - these are not allowed
				if (/^https?:\/\//i.test(trimmed) || trimmed.includes("/")) {
					return false;
				}
				// Basic hostname validation: allow alphanumeric, dots, hyphens, underscores, and IPv6 in brackets
				// Allow optional port at the end
				const hostnameRegex =
					/^(?:\[[^\]]+\]|[a-zA-Z0-9](?:[a-zA-Z0-9._-]{0,253}[a-zA-Z0-9])?)(?::\d+)?$/;
				return hostnameRegex.test(trimmed);
			},
			{
				message:
					"Invalid registry URL. Please enter only the hostname (e.g., example.com or registry.example.com). Do not include protocol (https://) or paths.",
			},
		),
	imagePrefix: z.string(),
	serverId: z.string().optional(),
	isEditing: z.boolean().optional(),
});

type AddRegistry = z.infer<typeof AddRegistrySchema>;

interface Props {
	registryId?: string;
}

export const HandleRegistry = ({ registryId }: Props) => {
	const utils = api.useUtils();
	const [isOpen, setIsOpen] = useState(false);
	const [preset, setPreset] = useState<Preset>("custom");
	const [useAsDefault, setUseAsDefault] = useState<boolean | null>(null);

	const { data: registry } = api.registry.one.useQuery(
		{
			registryId: registryId || "",
		},
		{
			enabled: !!registryId,
		},
	);

	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: me } = api.user.get.useQuery();
	const isAdmin = me?.role === "owner" || me?.role === "admin";
	const { data: defaults } = api.platformDefaults.get.useQuery(undefined, {
		enabled: isAdmin && !registryId,
	});
	const { data: registries } = api.registry.all.useQuery(undefined, {
		enabled: isAdmin && !registryId,
	});
	const setDefaultRegistry =
		api.platformDefaults.setDefaultRegistry.useMutation();
	const hasDefault = !!registries?.some(
		(r) => r.registryId === defaults?.defaultRegistryId,
	);
	const offerDefault = isAdmin && !registryId && !!defaults && !!registries;
	const makeDefault = useAsDefault ?? !hasDefault;

	const { mutateAsync, error, isError } = registryId
		? api.registry.update.useMutation()
		: api.registry.create.useMutation();
	const { data: deployServers } = api.server.withSSHKey.useQuery();
	const { data: buildServers } = api.server.buildServers.useQuery();
	const servers = [...(deployServers || []), ...(buildServers || [])];
	const {
		mutateAsync: testRegistry,
		isPending,
		error: testRegistryError,
		isError: testRegistryIsError,
	} = api.registry.testRegistry.useMutation();
	const {
		mutateAsync: testRegistryById,
		isPending: isPendingById,
		error: testRegistryByIdError,
		isError: testRegistryByIdIsError,
	} = api.registry.testRegistryById.useMutation();
	const form = useForm<AddRegistry>({
		defaultValues: {
			username: "",
			password: "",
			registryUrl: "",
			imagePrefix: "",
			registryName: "",
			serverId: "",
			isEditing: !!registryId,
		},
		resolver: zodResolver(
			AddRegistrySchema.refine(
				(data) => {
					// When creating a new registry, password is required
					if (
						!data.isEditing &&
						(!data.password || data.password.length === 0)
					) {
						return false;
					}
					return true;
				},
				{
					message: "Password is required",
					path: ["password"],
				},
			),
		),
	});

	const password = form.watch("password");
	const username = form.watch("username");
	const registryUrl = form.watch("registryUrl");
	const registryName = form.watch("registryName");
	const imagePrefix = form.watch("imagePrefix");
	const serverId = form.watch("serverId");
	const selectedServer = servers?.find(
		(server) => server.serverId === serverId,
	);

	const choosePreset = (next: Preset) => {
		setPreset(next);
		if (next === "ghcr") {
			form.setValue("registryUrl", "ghcr.io");
			if (!form.getValues("registryName"))
				form.setValue("registryName", "GitHub Container Registry");
			if (!form.getValues("imagePrefix"))
				form.setValue("imagePrefix", form.getValues("username").toLowerCase());
		}
	};

	useEffect(() => {
		if (registry) {
			form.reset({
				username: registry.username,
				password: "",
				registryUrl: registry.registryUrl,
				imagePrefix: registry.imagePrefix || "",
				registryName: registry.registryName,
				isEditing: true,
			});
		} else {
			form.reset({
				username: "",
				password: "",
				registryUrl: "",
				imagePrefix: "",
				serverId: "",
				isEditing: false,
			});
			setPreset("custom");
			setUseAsDefault(null);
		}
	}, [form, form.reset, form.formState.isSubmitSuccessful, registry]);

	const onSubmit = async (data: AddRegistry) => {
		const payload: any = {
			registryName: data.registryName,
			username: data.username,
			registryUrl: data.registryUrl || "",
			registryType: "cloud",
			imagePrefix: data.imagePrefix,
			serverId: data.serverId,
			registryId: registryId || "",
		};

		// Only include password if it's been provided (not empty)
		// When editing, empty password means "keep the existing password"
		if (data.password && data.password.length > 0) {
			payload.password = data.password;
		}

		await mutateAsync(payload)
			.then(async (saved) => {
				const createdId =
					!registryId && typeof saved === "object" ? saved.registryId : null;
				if (offerDefault && makeDefault && createdId) {
					await setDefaultRegistry
						.mutateAsync({ registryId: createdId })
						.then(() => utils.platformDefaults.get.invalidate())
						.catch(() =>
							toast.error(
								"Registry added, but it couldn't be made the default",
							),
						);
				}
				await utils.registry.all.invalidate();
				toast.success(registryId ? "Registry updated" : "Registry added");
				setIsOpen(false);
			})
			.catch(() => {
				toast.error(
					registryId ? "Error updating a registry" : "Error adding a registry",
				);
			});
	};

	return (
		<Dialog open={isOpen} onOpenChange={setIsOpen}>
			<DialogTrigger asChild>
				{registryId ? (
					<Button
						aria-label="Edit"
						variant="ghost"
						size="icon"
						className="text-muted-foreground hover:text-foreground"
					>
						<PenBoxIcon className="size-3.5" />
					</Button>
				) : (
					<Button>
						<PlusIcon className="h-4 w-4" />
						Add registry
					</Button>
				)}
			</DialogTrigger>
			<DialogContent className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Add an external registry</DialogTitle>
					<DialogDescription>
						Fill in the following fields to add an external registry.
					</DialogDescription>
				</DialogHeader>
				{(isError || testRegistryIsError || testRegistryByIdIsError) && (
					<div className="flex flex-row gap-4 rounded-lg bg-red-50 p-2 dark:bg-red-950">
						<AlertTriangle className="text-red-600 dark:text-red-400" />
						<span className="text-sm text-red-600 dark:text-red-400">
							{testRegistryError?.message ||
								testRegistryByIdError?.message ||
								error?.message ||
								""}
						</span>
					</div>
				)}
				<Form {...form}>
					<form
						onSubmit={form.handleSubmit(onSubmit)}
						className="grid grid-cols-1 sm:grid-cols-2 w-full gap-4"
					>
						{!registryId && (
							<div className="flex flex-col gap-2 sm:col-span-2">
								<Label htmlFor="registry-preset">Registry</Label>
								<Select
									value={preset}
									onValueChange={(value) => choosePreset(value as Preset)}
								>
									<SelectTrigger id="registry-preset" className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="custom">Any registry</SelectItem>
										<SelectItem value="ghcr">
											GitHub Container Registry
										</SelectItem>
									</SelectContent>
								</Select>
								{preset === "ghcr" && (
									<p className="text-muted-foreground text-sm">
										Use a classic personal access token with write:packages;
										GHCR doesn't accept GitHub App tokens.{" "}
										<a
											href={GHCR_TOKEN_URL}
											target="_blank"
											rel="noreferrer"
											className="inline-flex items-center gap-1 text-foreground underline-offset-4 hover:underline"
										>
											Create a token
											<ExternalLink className="size-3" />
										</a>
									</p>
								)}
							</div>
						)}
						<div className="flex flex-col gap-4">
							<FormField
								control={form.control}
								name="registryName"
								render={({ field }) => (
									<FormItem>
										<FormLabel>Registry name</FormLabel>
										<FormControl>
											<Input placeholder="Registry name" {...field} />
										</FormControl>

										<FormMessage />
									</FormItem>
								)}
							/>
						</div>
						<div className="flex flex-col gap-4">
							<FormField
								control={form.control}
								name="username"
								render={({ field }) => (
									<FormItem>
										<FormLabel>
											{preset === "ghcr" ? "GitHub username" : "Username"}
										</FormLabel>
										<FormControl>
											<Input
												placeholder="Username"
												autoComplete="username"
												{...field}
												onChange={(event) => {
													const previous = field.value.toLowerCase();
													const prefix = form.getValues("imagePrefix");
													field.onChange(event);
													if (
														preset === "ghcr" &&
														(!prefix || prefix === previous)
													)
														form.setValue(
															"imagePrefix",
															event.target.value.trim().toLowerCase(),
														);
												}}
											/>
										</FormControl>

										<FormMessage />
									</FormItem>
								)}
							/>
						</div>
						<div className="flex flex-col gap-4">
							<FormField
								control={form.control}
								name="password"
								render={({ field }) => (
									<FormItem>
										<FormLabel>
											{preset === "ghcr" ? "Token" : "Password"}
											{registryId && " (Optional)"}
										</FormLabel>
										{registryId && (
											<FormDescription>
												Leave blank to keep existing password. Enter new
												password to test or update it.
											</FormDescription>
										)}
										<FormControl>
											<Input
												placeholder={
													registryId
														? "Leave blank to keep existing"
														: "Password"
												}
												autoComplete="one-time-code"
												{...field}
												type="password"
											/>
										</FormControl>

										<FormMessage />
									</FormItem>
								)}
							/>
						</div>
						<div className="flex flex-col gap-4">
							<FormField
								control={form.control}
								name="imagePrefix"
								render={({ field }) => (
									<FormItem>
										<FormLabel>Image prefix</FormLabel>
										<FormControl>
											<Input
												{...field}
												placeholder={
													preset === "ghcr"
														? "GitHub user or organization"
														: "Image prefix"
												}
											/>
										</FormControl>
										{preset === "ghcr" && (
											<FormDescription>
												{`Images go to ghcr.io/${field.value || "<owner>"}/<app>.`}
											</FormDescription>
										)}

										<FormMessage />
									</FormItem>
								)}
							/>
						</div>
						<div className="flex flex-col gap-4  col-span-2">
							<FormField
								control={form.control}
								name="registryUrl"
								render={({ field }) => (
									<FormItem>
										<FormLabel>Registry URL</FormLabel>
										<FormDescription>
											Enter only the hostname (e.g.,
											aws_account_id.dkr.ecr.us-west-2.amazonaws.com).
										</FormDescription>
										<FormControl>
											<Input
												placeholder="aws_account_id.dkr.ecr.us-west-2.amazonaws.com"
												{...field}
											/>
										</FormControl>

										<FormMessage />
									</FormItem>
								)}
							/>
						</div>

						<div className="col-span-2">
							<FormField
								control={form.control}
								name="serverId"
								render={({ field }) => (
									<FormItem>
										<FormLabel>Server {!isCloud && "(Optional)"}</FormLabel>
										<FormDescription>
											{!isCloud ? (
												<>
													{serverId && serverId !== "none" && selectedServer ? (
														<>
															Authentication will be performed on{" "}
															<strong>{selectedServer.name}</strong>. This
															registry will be available on this server.
														</>
													) : (
														<>
															Choose where to authenticate with the registry. By
															default, authentication occurs on the Dokploy
															server. Select a specific server to authenticate
															from that server instead.
														</>
													)}
												</>
											) : (
												<>
													{serverId && serverId !== "none" && selectedServer ? (
														<>
															Authentication will be performed on{" "}
															<strong>{selectedServer.name}</strong>. This
															registry will be available on this server.
														</>
													) : (
														<>
															Select a server to authenticate with the registry.
															The authentication will be performed from the
															selected server.
														</>
													)}
												</>
											)}
										</FormDescription>
										<FormControl>
											<Select
												onValueChange={field.onChange}
												defaultValue={field.value}
											>
												<SelectTrigger className="w-full">
													<SelectValue placeholder="Select a server" />
												</SelectTrigger>
												<SelectContent>
													{deployServers && deployServers.length > 0 && (
														<SelectGroup>
															<SelectLabel>Deploy servers</SelectLabel>
															{deployServers.map((server) => (
																<SelectItem
																	key={server.serverId}
																	value={server.serverId}
																>
																	{server.name}
																</SelectItem>
															))}
														</SelectGroup>
													)}
													{buildServers && buildServers.length > 0 && (
														<SelectGroup>
															<SelectLabel>Build servers</SelectLabel>
															{buildServers.map((server) => (
																<SelectItem
																	key={server.serverId}
																	value={server.serverId}
																>
																	{server.name}
																</SelectItem>
															))}
														</SelectGroup>
													)}
													<SelectGroup>
														<SelectItem value={"none"}>None</SelectItem>
													</SelectGroup>
												</SelectContent>
											</Select>
										</FormControl>

										<FormMessage />
									</FormItem>
								)}
							/>
						</div>

						{offerDefault && (
							<div className="flex items-start justify-between gap-4 rounded-xl border p-3 sm:col-span-2">
								<div className="flex flex-col gap-1">
									<Label htmlFor="registry-default">
										Use as default for all apps
									</Label>
									<span className="text-muted-foreground text-xs">
										Apps that build on another server push here unless they pick
										their own registry.
									</span>
								</div>
								<Switch
									id="registry-default"
									checked={makeDefault}
									onCheckedChange={setUseAsDefault}
								/>
							</div>
						)}

						<DialogFooter className="flex flex-col w-full sm:justify-between gap-4 flex-wrap sm:flex-col col-span-2">
							<div className="flex flex-row gap-2 justify-between">
								<Button
									type="button"
									variant={"secondary"}
									isLoading={isPending || isPendingById}
									onClick={async () => {
										// When editing with empty password, use the existing password from DB
										if (registryId && (!password || password.length === 0)) {
											await testRegistryById({
												registryId: registryId || "",
												...(serverId && { serverId }),
											})
												.then((data) => {
													if (data) {
														toast.success("Registry Tested Successfully");
													} else {
														toast.error("Registry Test Failed");
													}
												})
												.catch(() => {
													toast.error("Error testing the registry");
												});
											return;
										}

										// When creating, password is required
										if (!registryId && (!password || password.length === 0)) {
											form.setError("password", {
												type: "manual",
												message: "Password is required",
											});
											return;
										}

										// When creating or editing with new password, validate and test with provided credentials
										const validationResult = AddRegistrySchema.safeParse({
											username,
											password,
											registryUrl,
											registryName: "Dokploy Registry",
											imagePrefix,
											serverId,
											isEditing: !!registryId,
										});

										if (!validationResult.success) {
											for (const issue of validationResult.error.issues) {
												form.setError(issue.path[0] as any, {
													type: "manual",
													message: issue.message,
												});
											}
											return;
										}

										await testRegistry({
											username: username,
											password: password,
											registryUrl: registryUrl || "",
											registryName: registryName,
											registryType: "cloud",
											imagePrefix: imagePrefix,
											serverId: serverId,
										})
											.then((data) => {
												if (data) {
													toast.success("Registry Tested Successfully");
												} else {
													toast.error("Registry Test Failed");
												}
											})
											.catch(() => {
												toast.error("Error testing the registry");
											});
									}}
								>
									Test registry
								</Button>
								<Button isLoading={form.formState.isSubmitting} type="submit">
									{registryId ? "Update" : "Create"}
								</Button>
							</div>
						</DialogFooter>
					</form>
				</Form>
			</DialogContent>
		</Dialog>
	);
};
