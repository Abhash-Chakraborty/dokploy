import {
	envTextDefinesPort,
	runtimePortFor,
} from "@dokploy/server/services/abhash/builds/runtime-port";
import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { EditorSkeleton } from "~/components/dashboard/shared/service-skeletons";
import { useEnvCompletionSource } from "~/components/shared/env-autocomplete";
import { FormActions } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { Card } from "~/components/ui/card";
import {
	Form,
	FormControl,
	FormDescription,
	FormField,
	FormItem,
	FormLabel,
} from "~/components/ui/form";
import { Secrets } from "~/components/ui/secrets";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

const addEnvironmentSchema = z.object({
	env: z.string(),
	buildArgs: z.string(),
	buildSecrets: z.string(),
	createEnvFile: z.boolean(),
});

type EnvironmentSchema = z.infer<typeof addEnvironmentSchema>;

interface Props {
	applicationId: string;
}

export const ShowEnvironment = ({ applicationId }: Props) => {
	const { data: permissions } = api.user.getPermissions.useQuery();
	const canWrite = permissions?.envVars.write ?? false;
	const utils = api.useUtils();
	const { mutateAsync, isPending } =
		api.application.saveEnvironment.useMutation();

	const { data, refetch } = api.application.one.useQuery(
		{
			applicationId,
		},
		{
			enabled: !!applicationId,
		},
	);

	const completionSource = useEnvCompletionSource({
		projectEnv: data?.environment?.project?.env,
		environmentEnv: data?.environment?.env,
		projectId: data?.environment?.projectId,
		environmentId: data?.environment?.environmentId,
	});

	const form = useForm<EnvironmentSchema>({
		defaultValues: {
			env: "",
			buildArgs: "",
			buildSecrets: "",
			createEnvFile: true,
		},
		resolver: zodResolver(addEnvironmentSchema),
	});

	// Watch form values
	const currentEnv = form.watch("env");
	const currentBuildArgs = form.watch("buildArgs");
	const currentBuildSecrets = form.watch("buildSecrets");
	const currentCreateEnvFile = form.watch("createEnvFile");
	const { isDirty } = form.formState;
	const hasChanges =
		currentEnv !== (data?.env || "") ||
		currentBuildArgs !== (data?.buildArgs || "") ||
		currentBuildSecrets !== (data?.buildSecrets || "") ||
		currentCreateEnvFile !== (data?.createEnvFile ?? true);

	// Skip reset while editing so background refetches don't wipe edits
	useEffect(() => {
		if (data && !isDirty) {
			form.reset({
				env: data.env || "",
				buildArgs: data.buildArgs || "",
				buildSecrets: data.buildSecrets || "",
				createEnvFile: data.createEnvFile ?? true,
			});
		}
	}, [data, isDirty, form]);

	const onSubmit = async (formData: EnvironmentSchema) => {
		mutateAsync({
			env: formData.env,
			buildArgs: formData.buildArgs,
			buildSecrets: formData.buildSecrets,
			createEnvFile: formData.createEnvFile,
			applicationId,
		})
			.then(async () => {
				toast.success("Environments Added");
				// Otherwise the reset effect re-applies the pre-save cached value
				utils.application.one.setData({ applicationId }, (prev) =>
					prev ? { ...prev, ...formData } : prev,
				);
				form.reset(formData);
				await refetch();
			})
			.catch(() => {
				toast.error("Error adding environment");
			});
	};

	const handleCancel = () => {
		form.reset({
			env: data?.env || "",
			buildArgs: data?.buildArgs || "",
			buildSecrets: data?.buildSecrets || "",
			createEnvFile: data?.createEnvFile ?? true,
		});
	};

	// Add keyboard shortcut for Ctrl+S/Cmd+S
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.code === "KeyS" && !isPending) {
				e.preventDefault();
				form.handleSubmit(onSubmit)();
			}
		};

		document.addEventListener("keydown", handleKeyDown);
		return () => {
			document.removeEventListener("keydown", handleKeyDown);
		};
	}, [form, onSubmit, isPending]);

	if (!data) return <EditorSkeleton title="Environment variables" />;

	const injectedPort = envTextDefinesPort(currentEnv)
		? null
		: runtimePortFor(data);

	return (
		<Card>
			<Form {...form}>
				<form
					onSubmit={form.handleSubmit(onSubmit)}
					className="@container flex w-full flex-col gap-6"
				>
					<Secrets
						name="env"
						title="Environment variables"
						description={
							<span>
								Available to the application at runtime.
								{hasChanges && (
									<span className="ml-2 font-medium text-foreground">
										Unsaved changes
									</span>
								)}
							</span>
						}
						placeholder={["NODE_ENV=production", "PORT=3000"].join("\n")}
						completionSource={completionSource}
						projectId={data?.environment?.projectId}
						environmentId={data?.environment?.environmentId}
						preview={{ serviceType: "application", serviceId: applicationId }}
					/>
					{injectedPort !== null && (
						<p className="-mt-4 text-muted-foreground text-sm">
							PORT={injectedPort} is set for you. Add your own PORT to override
							it.
						</p>
					)}
					{data?.buildType === "dockerfile" && (
						<div className="grid gap-6 *:min-w-0 @4xl:grid-cols-2">
							<Secrets
								name="buildArgs"
								projectId={data?.environment?.projectId}
								environmentId={data?.environment?.environmentId}
								title="Build-time arguments"
								description={
									<span>
										Only available while the image builds.{" "}
										<a
											className="text-primary"
											href="https://docs.docker.com/build/building/variables/"
											target="_blank"
											rel="noopener noreferrer"
										>
											Docker docs
										</a>
									</span>
								}
								placeholder="NPM_TOKEN=xyz"
								completionSource={completionSource}
							/>
							<Secrets
								name="buildSecrets"
								projectId={data?.environment?.projectId}
								environmentId={data?.environment?.environmentId}
								title="Build-time secrets"
								description={
									<span>
										For sensitive values; only available while the image builds.{" "}
										<a
											className="text-primary"
											href="https://docs.docker.com/build/building/secrets/"
											target="_blank"
											rel="noopener noreferrer"
										>
											Docker docs
										</a>
									</span>
								}
								placeholder="NPM_TOKEN=xyz"
								completionSource={completionSource}
							/>
						</div>
					)}
					{data?.buildType === "dockerfile" && (
						<FormField
							control={form.control}
							name="createEnvFile"
							render={({ field }) => (
								<FormItem className="flex flex-row items-start justify-between gap-6 space-y-0">
									<div className="space-y-0.5">
										<FormLabel>Create .env file</FormLabel>
										<FormDescription>
											Writes an .env file next to the Dockerfile during the
											build.
										</FormDescription>
									</div>
									<FormControl>
										<Switch
											checked={field.value}
											onCheckedChange={field.onChange}
											disabled={!canWrite}
										/>
									</FormControl>
								</FormItem>
							)}
						/>
					)}
					{canWrite && (
						<FormActions className="pt-0">
							<Button
								isLoading={isPending}
								type="submit"
								disabled={!hasChanges}
							>
								Save
							</Button>
							{hasChanges && (
								<Button type="button" variant="outline" onClick={handleCancel}>
									Cancel
								</Button>
							)}
						</FormActions>
					)}
				</form>
			</Form>
		</Card>
	);
};
