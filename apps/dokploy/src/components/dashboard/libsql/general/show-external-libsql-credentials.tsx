import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { AlertBlock } from "~/components/shared/alert-block";
import type { TileSpan } from "~/components/shared/layout";
import {
	FormActions,
	KeyValue,
	KeyValueList,
} from "~/components/shared/layout";
import { ReadOnlyForm, ReadOnlyNote } from "~/components/shared/read-only";
import { CredentialValue } from "~/components/shared/toggle-visibility-input";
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
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "~/components/ui/form";
import { Input } from "~/components/ui/input";
import { usePermissions } from "~/hooks/use-permissions";
import { api } from "~/utils/api";

const DockerProviderSchema = z.object({
	externalPort: z.preprocess((a) => {
		if (a === null || a === undefined || a === "") return null;
		const parsed = Number.parseInt(String(a), 10);
		return Number.isNaN(parsed) ? null : parsed;
	}, z
		.number()
		.gte(0, "Range must be 0 - 65535")
		.lte(65535, "Range must be 0 - 65535")
		.nullable()),
	externalGRPCPort: z.preprocess((a) => {
		if (a === null || a === undefined || a === "") return null;
		const parsed = Number.parseInt(String(a), 10);
		return Number.isNaN(parsed) ? null : parsed;
	}, z
		.number()
		.gte(0, "Range must be 0 - 65535")
		.lte(65535, "Range must be 0 - 65535")
		.nullable()),
	externalAdminPort: z.preprocess((a) => {
		if (a === null || a === undefined || a === "") return null;
		const parsed = Number.parseInt(String(a), 10);
		return Number.isNaN(parsed) ? null : parsed;
	}, z
		.number()
		.gte(0, "Range must be 0 - 65535")
		.lte(65535, "Range must be 0 - 65535")
		.nullable()),
});

type DockerProvider = z.infer<typeof DockerProviderSchema>;

interface Props {
	libsqlId: string;
	span?: TileSpan;
}
export const ShowExternalLibsqlCredentials = ({ libsqlId, span }: Props) => {
	const { data: permissions } = usePermissions();
	const readOnly = !permissions?.service.create;
	const { data: ip } = api.settings.getIp.useQuery();
	const { data, refetch } = api.libsql.one.useQuery({ libsqlId });
	const { mutateAsync, isPending } = api.libsql.saveExternalPorts.useMutation();
	const [connectionUrl, setConnectionUrl] = useState("");
	const [connectionGRPCUrl, setGRPCConnectionUrl] = useState("");
	const getIp = data?.server?.ipAddress || ip;

	const form = useForm({
		defaultValues: {},
		resolver: zodResolver(DockerProviderSchema),
	});

	useEffect(() => {
		if (data) {
			form.reset({
				externalPort: data.externalPort,
				externalGRPCPort: data.externalGRPCPort,
				externalAdminPort: data.externalAdminPort,
			});
		}
	}, [form.reset, data, form]);

	const onSubmit = async (values: DockerProvider) => {
		await mutateAsync({
			externalPort: values.externalPort,
			externalGRPCPort: values.externalGRPCPort,
			externalAdminPort: values.externalAdminPort,
			libsqlId,
		})
			.then(async () => {
				toast.success("External port/ports updated");
				await refetch();
			})
			.catch((error: Error) => {
				toast.error(error?.message || "Error saving the external port/ports");
			});
	};

	useEffect(() => {
		const port = form.watch("externalPort") || data?.externalPort;
		setConnectionUrl(
			`http://${data?.databaseUser}:${data?.databasePassword}@${getIp}:${port}`,
		);

		if (data?.sqldNode !== "replica") {
			const grpcPort = form.watch("externalGRPCPort") || data?.externalGRPCPort;
			setGRPCConnectionUrl(
				`http://${data?.databaseUser}:${data?.databasePassword}@${getIp}:${grpcPort}`,
			);
		}
	}, [
		data?.externalGRPCPort,
		data?.databasePassword,
		form,
		data?.databaseUser,
		getIp,
	]);

	return (
		<Card span={span}>
			<CardHeader>
				<CardTitle>External credentials</CardTitle>
				<CardDescription>
					Publish the database on ports of the server to reach it from the
					internet. The ports must not be used by anything else.
				</CardDescription>
				{readOnly && <ReadOnlyNote />}
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{!getIp && (
					<AlertBlock type="warning" className="max-w-3xl">
						Set the server's IP address in{" "}
						<Link to="/dashboard/settings/server" className="text-primary">
							{data?.serverId
								? "Remote servers > Server > Edit server > Update IP address"
								: "Web server > Server > Update server IP"}
						</Link>{" "}
						to get a working connection URL.
					</AlertBlock>
				)}
				<Form {...form}>
					<ReadOnlyForm
						readOnly={readOnly}
						onSubmit={form.handleSubmit(onSubmit)}
						className="flex flex-col gap-4"
					>
						<div className="grid max-w-[720px] gap-4 sm:grid-cols-3">
							<FormField
								control={form.control}
								name="externalPort"
								render={({ field }) => (
									<FormItem>
										<FormLabel>HTTP port</FormLabel>
										<FormControl>
											<Input
												placeholder="8080"
												{...field}
												value={field.value as string}
											/>
										</FormControl>
										<FormMessage />
									</FormItem>
								)}
							/>
							<FormField
								control={form.control}
								name="externalAdminPort"
								render={({ field }) => (
									<FormItem>
										<FormLabel>Admin port</FormLabel>
										<FormControl>
											<Input
												placeholder="5000"
												{...field}
												value={field.value as string}
											/>
										</FormControl>
										<FormMessage />
									</FormItem>
								)}
							/>
							{data?.sqldNode !== "replica" && (
								<FormField
									control={form.control}
									name="externalGRPCPort"
									render={({ field }) => (
										<FormItem>
											<FormLabel>gRPC port</FormLabel>
											<FormControl>
												<Input
													placeholder="5001"
													{...field}
													value={field.value as string}
												/>
											</FormControl>
											<FormMessage />
										</FormItem>
									)}
								/>
							)}
						</div>
						<FormActions className="pt-0">
							<Button type="submit" isLoading={isPending}>
								Save
							</Button>
						</FormActions>
					</ReadOnlyForm>
				</Form>
				{(!!data?.externalPort ||
					(data?.sqldNode !== "replica" && !!data?.externalGRPCPort)) && (
					<KeyValueList>
						{!!data?.externalPort && (
							<KeyValue label="Connection URL">
								<CredentialValue secret value={connectionUrl} />
							</KeyValue>
						)}
						{data?.sqldNode !== "replica" && !!data?.externalGRPCPort && (
							<KeyValue label="gRPC URL">
								<CredentialValue secret value={connectionGRPCUrl} />
							</KeyValue>
						)}
					</KeyValueList>
				)}
			</CardContent>
		</Card>
	);
};
