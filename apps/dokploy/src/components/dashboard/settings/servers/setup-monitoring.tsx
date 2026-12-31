import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "~/components/ui/button";
import {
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
import { NumberInput } from "~/components/ui/input";
import { api } from "~/utils/api";

interface Props {
	serverId?: string;
}

const Schema = z.object({
	interval: z.number().int().min(10, "At least 10 seconds"),
	retentionDays: z.number().int().min(1, "At least 1 day"),
});
type Schema = z.infer<typeof Schema>;

/** Installs or updates the small agent that keeps a server's usage history. */
export const SetupMonitoring = ({ serverId }: Props) => {
	const utils = api.useUtils();
	const remote = api.server.getAgentSettings.useQuery(
		{ serverId: serverId ?? "" },
		{ enabled: !!serverId },
	);
	const local = api.admin.getAgentSettings.useQuery(undefined, {
		enabled: !serverId,
	});
	const settings = serverId ? remote.data : local.data;

	const setupServer = api.server.setupMonitoring.useMutation();
	const setupLocal = api.admin.setupMonitoring.useMutation();

	const form = useForm<Schema>({
		resolver: zodResolver(Schema),
		defaultValues: { interval: 60, retentionDays: 30 },
	});

	useEffect(() => {
		if (!settings) return;
		form.reset({
			interval: settings.interval,
			retentionDays: settings.retentionDays,
		});
	}, [settings, form]);

	const onSubmit = async (values: Schema) => {
		if (!settings) return;
		const agentConfig = { ...settings, ...values };
		try {
			if (serverId) await setupServer.mutateAsync({ serverId, agentConfig });
			else await setupLocal.mutateAsync({ agentConfig });
			toast.success("Monitoring agent is running");
			await utils.server.getAgentMetrics.invalidate();
		} catch (error) {
			toast.error("Couldn't set up monitoring", {
				description: error instanceof Error ? error.message : undefined,
			});
		}
	};

	return (
		<>
			<CardHeader>
				<CardTitle>Usage history</CardTitle>
				<CardDescription>
					A small agent on the server reports CPU, memory, disk and network, for
					the server and each container. It reports over Dokploy's own
					connection, so no port has to be opened.
				</CardDescription>
			</CardHeader>
			<CardContent className="border-t px-3 py-6 sm:px-6">
				<Form {...form}>
					<form
						onSubmit={form.handleSubmit(onSubmit)}
						className="flex w-full flex-col gap-4"
					>
						<div className="grid gap-4 sm:grid-cols-2">
							<FormField
								control={form.control}
								name="interval"
								render={({ field }) => (
									<FormItem>
										<FormLabel>Report every (seconds)</FormLabel>
										<FormControl>
											<NumberInput placeholder="60" {...field} />
										</FormControl>
										<FormDescription>
											60 seconds is enough for the charts.
										</FormDescription>
										<FormMessage />
									</FormItem>
								)}
							/>
							<FormField
								control={form.control}
								name="retentionDays"
								render={({ field }) => (
									<FormItem>
										<FormLabel>Keep for (days)</FormLabel>
										<FormControl>
											<NumberInput placeholder="30" {...field} />
										</FormControl>
										<FormDescription>
											Older readings are deleted.
										</FormDescription>
										<FormMessage />
									</FormItem>
								)}
							/>
						</div>
						<div className="flex justify-end">
							<Button
								type="submit"
								disabled={!settings}
								isLoading={setupServer.isPending || setupLocal.isPending}
							>
								Save and start
							</Button>
						</div>
					</form>
				</Form>
			</CardContent>
		</>
	);
};
