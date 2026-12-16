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
		if (a !== null) {
			const parsed = Number.parseInt(z.string().parse(a), 10);
			return Number.isNaN(parsed) ? null : parsed;
		}
		return null;
	}, z
		.number()
		.gte(0, "Range must be 0 - 65535")
		.lte(65535, "Range must be 0 - 65535")
		.nullable()),
});

type DockerProvider = z.infer<typeof DockerProviderSchema>;

interface Props {
	mongoId: string;
	span?: TileSpan;
}
export const ShowExternalMongoCredentials = ({ mongoId, span }: Props) => {
	const { data: permissions } = usePermissions();
	const readOnly = !permissions?.service.create;
	const { data: ip } = api.settings.getIp.useQuery();
	const { data, refetch } = api.mongo.one.useQuery({ mongoId });
	const { mutateAsync, isPending } = api.mongo.saveExternalPort.useMutation();
	const [connectionUrl, setConnectionUrl] = useState("");
	const getIp = data?.server?.ipAddress || ip;
	const form = useForm({
		defaultValues: {},
		resolver: zodResolver(DockerProviderSchema),
	});

	useEffect(() => {
		if (data?.externalPort) {
			form.reset({
				externalPort: data.externalPort,
			});
		}
	}, [form.reset, data, form]);

	const onSubmit = async (values: DockerProvider) => {
		await mutateAsync({
			externalPort: values.externalPort,
			mongoId,
		})
			.then(async () => {
				toast.success("External port updated");
				await refetch();
			})
			.catch((error: Error) => {
				toast.error(error?.message || "Error saving the external port");
			});
	};

	useEffect(() => {
		const buildConnectionUrl = () => {
			const port = form.watch("externalPort") || data?.externalPort;

			const params = `authSource=admin${data?.replicaSets ? "" : "&directConnection=true"}`;
			return `mongodb://${data?.databaseUser}:${data?.databasePassword}@${getIp}:${port}/?${params}`;
		};

		setConnectionUrl(buildConnectionUrl());
	}, [
		data?.appName,
		data?.externalPort,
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
					Publish the database on a port of the server to reach it from the
					internet. The port must not be used by anything else.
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
						<FormField
							control={form.control}
							name="externalPort"
							render={({ field }) => {
								return (
									<FormItem className="max-w-60">
										<FormLabel>External port</FormLabel>
										<FormControl>
											<Input
												placeholder="27017"
												{...field}
												value={field.value as string}
											/>
										</FormControl>
										<FormMessage />
									</FormItem>
								);
							}}
						/>
						<FormActions className="pt-0">
							<Button type="submit" isLoading={isPending}>
								Save
							</Button>
						</FormActions>
					</ReadOnlyForm>
				</Form>
				{!!data?.externalPort && (
					<KeyValueList>
						<KeyValue label="Connection URL">
							<CredentialValue secret value={connectionUrl} />
						</KeyValue>
					</KeyValueList>
				)}
			</CardContent>
		</Card>
	);
};
