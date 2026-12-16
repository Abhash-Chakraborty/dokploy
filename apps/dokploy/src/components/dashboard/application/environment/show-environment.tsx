import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { useEnvReview } from "~/components/abhash/env-table/env-review";
import { EnvTable } from "~/components/abhash/env-table/env-table";
import { EnvViewToggle } from "~/components/abhash/env-table/env-view-toggle";
import {
	useEnvView,
	useRevealedBaseline,
	useRevealIntoForm,
} from "~/components/abhash/env-table/use-env-reveal";
import { ResolvedPreview } from "~/components/abhash/vault/resolved-preview";
import { SecretsMenu } from "~/components/abhash/vault/secrets-menu";
import { EditorSkeleton } from "~/components/dashboard/shared/service-skeletons";
import { CodeEditor } from "~/components/shared/code-editor";
import { useEnvCompletionSource } from "~/components/shared/env-autocomplete";
import { FormActions } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardAction,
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
import { Switch } from "~/components/ui/switch";
import { Toggle } from "~/components/ui/toggle";
import { usePermissions } from "~/hooks/use-permissions";
import { api } from "~/utils/api";
import type { ServiceType } from "../advanced/show-resources";

const addEnvironmentSchema = z.object({
	environment: z.string(),
	createEnvFile: z.boolean(),
});

type EnvironmentSchema = z.infer<typeof addEnvironmentSchema>;

interface Props {
	id: string;
	type: Exclude<ServiceType | "compose", "application">;
}

export const ShowEnvironment = ({ id, type }: Props) => {
	const { data: permissions } = usePermissions();
	const canWrite = permissions?.envVars.write ?? false;
	const queryMap = {
		compose: () =>
			api.compose.one.useQuery({ composeId: id }, { enabled: !!id }),
		libsql: () => api.libsql.one.useQuery({ libsqlId: id }, { enabled: !!id }),
		mariadb: () =>
			api.mariadb.one.useQuery({ mariadbId: id }, { enabled: !!id }),
		mongo: () => api.mongo.one.useQuery({ mongoId: id }, { enabled: !!id }),
		mysql: () => api.mysql.one.useQuery({ mysqlId: id }, { enabled: !!id }),
		postgres: () =>
			api.postgres.one.useQuery({ postgresId: id }, { enabled: !!id }),
		redis: () => api.redis.one.useQuery({ redisId: id }, { enabled: !!id }),
	};
	const { data, refetch } = queryMap[type]
		? queryMap[type]()
		: api.mongo.one.useQuery({ mongoId: id }, { enabled: !!id });
	const [isEnvVisible, setIsEnvVisible] = useState(true);
	const completionSource = useEnvCompletionSource({
		projectEnv: data?.environment?.project?.env,
		environmentEnv: data?.environment?.env,
		projectId: data?.environment?.projectId,
		environmentId: data?.environment?.environmentId,
	});

	const mutationMap = {
		compose: () => api.compose.saveEnvironment.useMutation(),
		libsql: () => api.libsql.saveEnvironment.useMutation(),
		mariadb: () => api.mariadb.saveEnvironment.useMutation(),
		mongo: () => api.mongo.saveEnvironment.useMutation(),
		mysql: () => api.mysql.saveEnvironment.useMutation(),
		postgres: () => api.postgres.saveEnvironment.useMutation(),
		redis: () => api.redis.saveEnvironment.useMutation(),
	};
	const { mutateAsync, isPending } = mutationMap[type]
		? mutationMap[type]()
		: api.mongo.saveEnvironment.useMutation();

	const [view, setView] = useEnvView();
	const review = useEnvReview();
	const { revealed, setRevealed, pick } = useRevealedBaseline();
	const savedEnv = pick("env", data?.env);

	const form = useForm<EnvironmentSchema>({
		defaultValues: {
			environment: "",
			createEnvFile: true,
		},
		resolver: zodResolver(addEnvironmentSchema),
	});

	const { revealNow, isRevealing } = useRevealIntoForm(form, {
		target: type,
		id,
		fields: { environment: "env" },
		onRevealed: setRevealed,
	});

	const onVisibilityChange = async (hidden: boolean) => {
		if (!hidden) await revealNow();
		setIsEnvVisible(hidden);
	};

	const currentEnvironment = form.watch("environment");
	const currentCreateEnvFile = form.watch("createEnvFile");
	const composeData =
		type === "compose"
			? (data as { createEnvFile?: boolean; sourceType?: string } | undefined)
			: undefined;

	const showCreateEnvFileToggle =
		type === "compose" &&
		(composeData?.sourceType !== "raw" || composeData?.createEnvFile === false);
	const hasChanges =
		currentEnvironment !== savedEnv ||
		(showCreateEnvFileToggle &&
			currentCreateEnvFile !== (composeData?.createEnvFile ?? true));

	useEffect(() => {
		if (data && !form.formState.isDirty) {
			form.reset({
				environment: savedEnv,
				createEnvFile: composeData?.createEnvFile ?? true,
			});
		}
	}, [data, form, savedEnv]);

	const onSubmit = async (formData: EnvironmentSchema) => {
		if (
			view === "table" &&
			!(await review.confirm([
				{
					label: "Environment variables",
					before: savedEnv,
					after: formData.environment,
				},
			]))
		) {
			return;
		}
		mutateAsync({
			composeId: id || "",
			libsqlId: id || "",
			mariadbId: id || "",
			mongoId: id || "",
			mysqlId: id || "",
			postgresId: id || "",
			redisId: id || "",
			env: formData.environment,
			...(type === "compose" && {
				createEnvFile: formData.createEnvFile,
			}),
		})
			.then(async () => {
				toast.success("Environments Added");
				if (revealed) setRevealed({ ...revealed, env: formData.environment });
				form.reset(formData);
				await refetch();
			})
			.catch(() => {
				toast.error("Error adding environment");
			});
	};

	const handleCancel = () => {
		form.reset({
			environment: savedEnv,
			createEnvFile: composeData?.createEnvFile ?? true,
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

	return (
		<Card>
			{review.dialog}
			<CardHeader>
				<CardTitle>Environment variables</CardTitle>
				<CardDescription>
					Available to the service at runtime.
					{hasChanges && (
						<span className="ml-2 font-medium text-foreground">
							Unsaved changes
						</span>
					)}
				</CardDescription>
				<CardAction className="flex flex-wrap items-center justify-end gap-2">
					<ResolvedPreview serviceType={type} serviceId={id} />
					<SecretsMenu
						projectId={data?.environment?.projectId}
						environmentId={data?.environment?.environmentId}
						currentEnv={form.watch("environment") ?? ""}
						onImport={(next) =>
							form.setValue("environment", next, {
								shouldDirty: true,
							})
						}
					/>
					<EnvViewToggle view={view} onChange={setView} />
					{view === "raw" && (
						<Toggle
							aria-label={isEnvVisible ? "Show values" : "Hide values"}
							pressed={isEnvVisible}
							disabled={isRevealing}
							onPressedChange={onVisibilityChange}
						>
							{isEnvVisible ? (
								<EyeOffIcon className="h-4 w-4 text-muted-foreground" />
							) : (
								<EyeIcon className="h-4 w-4 text-muted-foreground" />
							)}
						</Toggle>
					)}
				</CardAction>
			</CardHeader>
			<CardContent>
				<Form {...form}>
					<form
						id="hook-form"
						onSubmit={form.handleSubmit(onSubmit)}
						className="w-full space-y-4"
					>
						<FormField
							control={form.control}
							name="environment"
							render={({ field }) => (
								<FormItem>
									<FormControl className="">
										{view === "table" ? (
											<EnvTable
												value={field.value ?? ""}
												onChange={field.onChange}
												readOnly={!canWrite}
												onReveal={revealNow}
												isRevealing={isRevealing}
												copySource={
													data.environment
														? {
																projectId: data.environment.projectId,
																environmentId: data.environment.environmentId,
																target: type,
															}
														: undefined
												}
											/>
										) : (
											<CodeEditor
												style={
													{
														WebkitTextSecurity: isEnvVisible ? "disc" : null,
													} as CSSProperties
												}
												language="properties"
												completionSource={completionSource}
												disabled={isEnvVisible}
												className="font-mono"
												wrapperClassName="compose-file-editor"
												placeholder={`NODE_ENV=production
PORT=3000
														`}
												{...field}
											/>
										)}
									</FormControl>
									<FormMessage />
								</FormItem>
							)}
						/>

						{showCreateEnvFileToggle && (
							<FormField
								control={form.control}
								name="createEnvFile"
								render={({ field }) => (
									<FormItem className="flex flex-row items-start justify-between gap-6 space-y-0">
										<div className="space-y-0.5">
											<FormLabel>Create .env file</FormLabel>
											<FormDescription>
												Writes an .env file next to the compose file on each
												deploy. Turn it off to keep the repository's own .env;
												the variables above are then ignored.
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
									<Button
										type="button"
										variant="outline"
										onClick={handleCancel}
									>
										Cancel
									</Button>
								)}
							</FormActions>
						)}
					</form>
				</Form>
			</CardContent>
		</Card>
	);
};
