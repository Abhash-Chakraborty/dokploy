import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { PublicAddressField } from "~/components/abhash/dns/public-address-field";
import { EdgeForwardingSwitch } from "~/components/abhash/edge/edge-forwarding-switch";
import { ReservedServerSwitch } from "~/components/abhash/servers/reserved";
import { AlertBlock } from "~/components/shared/alert-block";
import { InfoTooltip } from "~/components/shared/info-tooltip";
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
import { DropdownMenuItem } from "~/components/ui/dropdown-menu";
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
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { Textarea } from "~/components/ui/textarea";
import { api } from "~/utils/api";
import { ConnectServer, useConnectServer } from "./connect-server";
import { SetupServer } from "./setup-server";

const Schema = z.object({
	name: z.string().min(1, {
		message: "Name is required",
	}),
	description: z.string().optional(),
	ipAddress: z.string().min(1, {
		message: "IP Address is required",
	}),
	port: z.number().optional(),
	username: z.string().optional(),
	sshKeyId: z.string().min(1, {
		message: "SSH Key is required",
	}),
	serverType: z.enum(["deploy", "build", "both"]).default("deploy"),
	enableDockerCleanup: z.boolean().default(true),
});

type Schema = z.infer<typeof Schema>;

interface Props {
	serverId?: string;
	children?: React.ReactNode;
}

export const HandleServers = ({ serverId, children }: Props) => {
	const utils = api.useUtils();
	const [isOpen, setIsOpen] = useState(false);
	const [setupServerId, setSetupServerId] = useState<string | null>(null);
	const connectSession = useConnectServer();
	const { data: canCreateMoreServers, refetch } =
		api.stripe.canCreateMoreServers.useQuery();

	const { data, refetch: refetchServer } = api.server.one.useQuery(
		{
			serverId: serverId || "",
		},
		{
			enabled: !!serverId,
		},
	);

	const isCloudServer = !!data?.isCloudServer;
	const { data: sshKeys } = api.sshKey.all.useQuery();
	const { data: auth } = api.user.get.useQuery();
	const { mutateAsync, error, isPending, isError } = serverId
		? api.server.update.useMutation()
		: api.server.create.useMutation();
	const form = useForm({
		defaultValues: {
			description: "",
			name: "",
			ipAddress: "",
			port: 22,
			username: "root",
			sshKeyId: "",
			serverType: "deploy",
			enableDockerCleanup: true,
		},
		resolver: zodResolver(Schema),
	});

	useEffect(() => {
		form.reset({
			description: data?.description || "",
			name: data?.name || "",
			ipAddress: data?.ipAddress || "",
			port: data?.port || 22,
			username: data?.username || "root",
			sshKeyId: data?.sshKeyId || "",
			serverType: data?.serverType || "deploy",
			enableDockerCleanup: data?.enableDockerCleanup ?? true,
		});
	}, [form, form.reset, form.formState.isSubmitSuccessful, data]);

	useEffect(() => {
		refetch();
	}, [isOpen]);

	const onSubmit = async (data: Schema) => {
		await mutateAsync({
			name: data.name,
			description: data.description || "",
			ipAddress: data.ipAddress?.trim() || "",
			port: data.port || 22,
			username: data.username || "root",
			sshKeyId: data.sshKeyId || "",
			serverType: data.serverType || "deploy",
			enableDockerCleanup: data.enableDockerCleanup,
			serverId: serverId || "",
		})
			.then(async (_data) => {
				await utils.server.all.invalidate();
				refetchServer();
				toast.success(serverId ? "Server Updated" : "Server Created");
				setIsOpen(false);
			})
			.catch(() => {
				toast.error(
					serverId ? "Error updating a server" : "Error creating a server",
				);
			});
	};

	const manualForm = (
		<>
			{!canCreateMoreServers && (
				<AlertBlock type="warning" className="mt-4">
					You cannot create more servers,{" "}
					<Link to="/dashboard/settings/billing" className="text-primary">
						Please upgrade your plan
					</Link>
				</AlertBlock>
			)}
			{isError && <AlertBlock type="error">{error?.message}</AlertBlock>}
			<Form {...form}>
				<form
					id="hook-form-add-server"
					onSubmit={form.handleSubmit(onSubmit)}
					className="grid w-full gap-4"
				>
					<div className="flex flex-col gap-4 ">
						<FormField
							control={form.control}
							name="name"
							render={({ field }) => (
								<FormItem>
									<FormLabel>Name</FormLabel>
									<FormControl>
										<Input placeholder="Hostinger Server" {...field} />
									</FormControl>

									<FormMessage />
								</FormItem>
							)}
						/>
					</div>
					<FormField
						control={form.control}
						name="description"
						render={({ field }) => (
							<FormItem>
								<FormLabel>Description</FormLabel>
								<FormControl>
									<Textarea
										placeholder="This server is for databases..."
										className="resize-none"
										{...field}
									/>
								</FormControl>

								<FormMessage />
							</FormItem>
						)}
					/>
					<FormField
						control={form.control}
						name="serverType"
						render={({ field }) => {
							const serverTypeValue = form.watch("serverType");
							return (
								<FormItem>
									<FormLabel className="flex items-center gap-1.5">
										Server type
										<InfoTooltip
											content={
												<>
													Deploy servers run workloads. Build servers only
													compile images and are not deployment targets.
												</>
											}
										/>
									</FormLabel>
									<Select
										onValueChange={field.onChange}
										defaultValue={field.value}
									>
										<SelectTrigger>
											<SelectValue placeholder="Select a server type" />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="deploy">Deploy</SelectItem>
											<SelectItem value="build">Build</SelectItem>
											<SelectItem value="both">Build and deploy</SelectItem>
										</SelectContent>
									</Select>
									<FormMessage />
									<FormDescription>
										{serverTypeValue === "deploy"
											? "Runs deployed services."
											: serverTypeValue === "build"
												? "Builds images and never runs services, so it can't be picked as a deploy target."
												: "Runs services and also builds images for other servers."}
									</FormDescription>
								</FormItem>
							);
						}}
					/>
					{isCloudServer && (
						<AlertBlock type="info">
							This is a Cloud Server, so its IP, port, username and SSH key are
							managed by Dokploy Cloud.
						</AlertBlock>
					)}
					<FormField
						control={form.control}
						name="sshKeyId"
						render={({ field }) => (
							<FormItem>
								<FormLabel>Select a SSH key</FormLabel>
								<Select
									onValueChange={field.onChange}
									defaultValue={field.value}
									disabled={isCloudServer}
								>
									<SelectTrigger>
										<SelectValue placeholder="Select a SSH Key" />
									</SelectTrigger>
									<SelectContent>
										{sshKeys?.map((sshKey) => (
											<SelectItem key={sshKey.sshKeyId} value={sshKey.sshKeyId}>
												{sshKey.name}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								<FormMessage />
							</FormItem>
						)}
					/>
					<div className="grid grid-cols-2 gap-4">
						<FormField
							control={form.control}
							name="ipAddress"
							render={({ field }) => (
								<FormItem>
									<FormLabel>IP address</FormLabel>
									<FormControl>
										<Input
											placeholder="192.168.1.100"
											{...field}
											disabled={isCloudServer}
										/>
									</FormControl>

									<FormMessage />
								</FormItem>
							)}
						/>
						<FormField
							control={form.control}
							name="port"
							render={({ field }) => (
								<FormItem>
									<FormLabel>Port</FormLabel>
									<FormControl>
										<Input
											placeholder="22"
											{...field}
											disabled={isCloudServer}
											onChange={(e) => {
												const value = e.target.value;
												if (value === "") {
													field.onChange(0);
												} else {
													const number = Number.parseInt(value, 10);
													if (!Number.isNaN(number)) {
														field.onChange(number);
													}
												}
											}}
										/>
									</FormControl>

									<FormMessage />
								</FormItem>
							)}
						/>
					</div>

					<FormField
						control={form.control}
						name="username"
						render={({ field }) => (
							<FormItem>
								<FormLabel>Username</FormLabel>
								<FormControl>
									<Input
										placeholder="root"
										{...field}
										disabled={isCloudServer}
									/>
								</FormControl>
								<FormDescription>
									Use &quot;root&quot; or a non-root user with passwordless sudo
									access.
								</FormDescription>
								<FormMessage />
							</FormItem>
						)}
					/>
					<FormField
						control={form.control}
						name="enableDockerCleanup"
						render={({ field }) => (
							<FormItem className="flex flex-row items-center justify-between py-3 border-b border-border/60 last:border-b-0">
								<div className="space-y-0.5">
									<FormLabel>Enable Docker cleanup</FormLabel>
									<FormDescription>
										Automatically prune unused Docker images daily. Keeps disk
										usage in check on this remote server.
									</FormDescription>
								</div>
								<FormControl>
									<Switch
										checked={field.value}
										onCheckedChange={field.onChange}
									/>
								</FormControl>
							</FormItem>
						)}
					/>
				</form>
				{serverId && <PublicAddressField serverId={serverId} />}
				{serverId && <EdgeForwardingSwitch serverId={serverId} />}
				{serverId && <ReservedServerSwitch serverId={serverId} />}

				<DialogFooter>
					<Button
						isLoading={isPending}
						disabled={!canCreateMoreServers && !serverId}
						form="hook-form-add-server"
						type="submit"
					>
						{serverId ? "Update" : "Create"}
					</Button>
				</DialogFooter>
			</Form>
		</>
	);

	return (
		<>
			<Dialog open={isOpen} onOpenChange={setIsOpen}>
				{children ? (
					<DialogTrigger asChild>{children}</DialogTrigger>
				) : serverId ? (
					<DialogTrigger asChild>
						<DropdownMenuItem
							className="w-full cursor-pointer "
							onSelect={(e) => {
								e.preventDefault();
							}}
						>
							Edit server
						</DropdownMenuItem>
					</DialogTrigger>
				) : (
					<DialogTrigger asChild>
						<Button>
							<PlusIcon className="h-4 w-4" />
							Create server
						</Button>
					</DialogTrigger>
				)}
				<DialogContent
					className="sm:max-w-3xl "
					onCloseAutoFocus={(e) => e.preventDefault()}
				>
					<DialogHeader>
						<DialogTitle>{serverId ? "Edit" : "Create"} server</DialogTitle>
						<DialogDescription>
							{serverId ? "Edit" : "Create"} a server to deploy your
							applications remotely.
						</DialogDescription>
					</DialogHeader>
					{serverId ? (
						manualForm
					) : (
						<Tabs defaultValue="command">
							<TabsList className="grid w-full grid-cols-2">
								<TabsTrigger value="command">Run a command</TabsTrigger>
								<TabsTrigger value="manual">Manual (SSH)</TabsTrigger>
							</TabsList>
							<TabsContent value="command" forceMount className="pt-2">
								<ConnectServer
									session={connectSession}
									onClose={() => setIsOpen(false)}
									onCompleteSetup={(id) => {
										setIsOpen(false);
										setSetupServerId(id);
									}}
								/>
							</TabsContent>
							<TabsContent value="manual" className="grid gap-4 pt-2">
								{manualForm}
							</TabsContent>
						</Tabs>
					)}
				</DialogContent>
			</Dialog>
			{setupServerId && (
				<SetupServer
					serverId={setupServerId}
					open
					defaultTab="deployments"
					onOpenChange={(open) => {
						if (!open) {
							setSetupServerId(null);
							utils.server.all.invalidate();
						}
					}}
				/>
			)}
		</>
	);
};
