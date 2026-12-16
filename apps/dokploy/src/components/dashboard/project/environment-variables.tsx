import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { EyeIcon, Terminal } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { useEnvReview } from "~/components/abhash/env-table/env-review";
import { hasMaskedValues } from "~/components/abhash/env-table/env-rows";
import { EnvTable } from "~/components/abhash/env-table/env-table";
import { EnvViewToggle } from "~/components/abhash/env-table/env-view-toggle";
import {
	useEnvView,
	useRevealedBaseline,
	useRevealIntoForm,
} from "~/components/abhash/env-table/use-env-reveal";
import { SecretsMenu } from "~/components/abhash/vault/secrets-menu";
import { AlertBlock } from "~/components/shared/alert-block";
import { CodeEditor } from "~/components/shared/code-editor";
import { useEnvCompletionSource } from "~/components/shared/env-autocomplete";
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
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "~/components/ui/form";
import { usePermissions } from "~/hooks/use-permissions";
import { api } from "~/utils/api";

const updateEnvironmentSchema = z.object({
	env: z.string().optional(),
});

type UpdateEnvironment = z.infer<typeof updateEnvironmentSchema>;

interface Props {
	environmentId: string;
	children?: React.ReactNode;
}

export const EnvironmentVariables = ({ environmentId, children }: Props) => {
	const { data: permissions } = usePermissions();
	const canRead = permissions?.environmentEnvVars.read ?? false;
	const canWrite = permissions?.environmentEnvVars.write ?? false;
	const [isOpen, setIsOpen] = useState(false);
	const utils = api.useUtils();
	const { mutateAsync, error, isError, isPending } =
		api.environment.update.useMutation();
	const { data } = api.environment.one.useQuery(
		{
			environmentId,
		},
		{
			enabled: !!environmentId,
		},
	);

	const [view, setView] = useEnvView();
	const review = useEnvReview();
	const { revealed, setRevealed, pick } = useRevealedBaseline();
	const savedEnv = pick("env", data?.env);
	const usage = api.envTools.usage.useQuery(
		{ scope: "environment", id: environmentId },
		{ enabled: isOpen && view === "table" && !!environmentId },
	);

	const completionSource = useEnvCompletionSource({
		includeShared: false,
		projectId: data?.projectId,
		environmentId,
	});
	const form = useForm<UpdateEnvironment>({
		defaultValues: {
			env: data?.env ?? "",
		},
		resolver: zodResolver(updateEnvironmentSchema),
	});

	const { revealNow, isRevealing } = useRevealIntoForm(form, {
		target: "environment",
		id: environmentId,
		fields: { env: "env" },
		onRevealed: setRevealed,
	});

	useEffect(() => {
		if (data && !form.formState.isDirty) {
			form.reset({
				env: savedEnv,
			});
		}
	}, [data, form, savedEnv]);

	const onSubmit = async (formData: UpdateEnvironment) => {
		if (
			view === "table" &&
			!(await review.confirm([
				{ label: "Variables", before: savedEnv, after: formData.env || "" },
			]))
		) {
			return;
		}
		await mutateAsync({
			env: formData.env || "",
			environmentId: environmentId,
		})
			.then(() => {
				if (revealed) setRevealed({ ...revealed, env: formData.env || "" });
				form.reset({ env: formData.env || "" });
				toast.success("Environment variables updated successfully");
				utils.environment.one.invalidate({ environmentId });
			})
			.catch(() => {
				toast.error("Error updating the environment variables");
			})
			.finally(() => {});
	};

	// Add keyboard shortcut for Ctrl+S/Cmd+S
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if (
				(e.ctrlKey || e.metaKey) &&
				e.code === "KeyS" &&
				!isPending &&
				isOpen
			) {
				e.preventDefault();
				form.handleSubmit(onSubmit)();
			}
		};

		document.addEventListener("keydown", handleKeyDown);
		return () => {
			document.removeEventListener("keydown", handleKeyDown);
		};
	}, [form, onSubmit, isPending, isOpen]);

	if (!canRead) {
		return null;
	}

	return (
		<Dialog open={isOpen} onOpenChange={setIsOpen}>
			<DialogTrigger asChild>
				{children ?? (
					<DropdownMenuItem
						className="w-full cursor-pointer space-x-3"
						onSelect={(e) => e.preventDefault()}
					>
						<Terminal className="size-4" />
						<span>Environment variables</span>
					</DropdownMenuItem>
				)}
			</DialogTrigger>
			<DialogContent className="sm:max-w-6xl">
				{review.dialog}
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						Environment variables
						<InfoTooltip
							content={
								<span>
									<strong>Environment-level</strong> variables are shared across
									all services in this environment. Reference them from a
									service with <code>API_URL=${"{{environment.API_URL}}"}</code>
									, and a vault secret with{" "}
									<code>DB_URL=${"{{vault.<provider>.<secret>}}"}</code>.
									Service-level (project) variables, set on each service,
									override these for that service only.
								</span>
							}
						/>
					</DialogTitle>
					<DialogDescription>
						Update the environment variables that are accessible to all services
						in this environment.
					</DialogDescription>
				</DialogHeader>
				{isError && <AlertBlock type="error">{error?.message}</AlertBlock>}
				<div className="grid gap-4">
					<div className="grid items-center gap-4">
						<Form {...form}>
							<form
								onSubmit={form.handleSubmit(onSubmit)}
								className="grid w-full gap-4 "
							>
								<FormField
									control={form.control}
									name="env"
									render={({ field }) => (
										<FormItem>
											<div className="flex items-center justify-between">
												<FormLabel>Environment variables</FormLabel>
												<div className="flex flex-wrap items-center justify-end gap-2">
													<EnvViewToggle view={view} onChange={setView} />
													{hasMaskedValues(field.value) && (
														<Button
															type="button"
															variant="outline"
															size="sm"
															isLoading={isRevealing}
															onClick={() => revealNow()}
														>
															<EyeIcon className="size-3.5" />
															Show values
														</Button>
													)}
													<SecretsMenu
														projectId={data?.projectId}
														environmentId={environmentId}
														currentEnv={field.value ?? ""}
														onImport={(next) =>
															form.setValue("env", next, { shouldDirty: true })
														}
													/>
												</div>
											</div>
											<FormControl>
												{view === "table" ? (
													<EnvTable
														value={field.value ?? ""}
														onChange={field.onChange}
														readOnly={!canWrite}
														onReveal={revealNow}
														isRevealing={isRevealing}
														usage={{
															data: usage.data,
															isLoading: usage.isLoading,
														}}
														copySource={
															data
																? {
																		projectId: data.projectId,
																		environmentId,
																		target: "environment",
																	}
																: undefined
														}
													/>
												) : (
													<CodeEditor
														completionSource={completionSource}
														lineWrapping
														language="properties"
														readOnly={!canWrite}
														wrapperClassName="h-140 font-mono"
														placeholder={`NODE_ENV=development
DATABASE_URL=postgresql://localhost:5432/mydb
API_KEY=your-api-key-here

                                                    `}
														{...field}
													/>
												)}
											</FormControl>

											<pre>
												<FormMessage />
											</pre>
										</FormItem>
									)}
								/>
								{canWrite && (
									<DialogFooter>
										<Button isLoading={isPending} type="submit">
											Update
										</Button>
									</DialogFooter>
								)}
							</form>
						</Form>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
};
