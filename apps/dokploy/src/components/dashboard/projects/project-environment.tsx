import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { EyeIcon, FileIcon } from "lucide-react";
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

const updateProjectSchema = z.object({
	env: z.string().optional(),
});

type UpdateProject = z.infer<typeof updateProjectSchema>;

interface Props {
	projectId: string;
	children?: React.ReactNode;
}

export const ProjectEnvironment = ({ projectId, children }: Props) => {
	const { data: permissions } = usePermissions();
	const canRead = permissions?.projectEnvVars.read ?? false;
	const canWrite = permissions?.projectEnvVars.write ?? false;
	const [isOpen, setIsOpen] = useState(false);
	const utils = api.useUtils();
	const { mutateAsync, error, isError, isPending } =
		api.project.update.useMutation();
	const { data } = api.project.one.useQuery(
		{
			projectId,
		},
		{
			enabled: !!projectId,
		},
	);

	const [view, setView] = useEnvView();
	const review = useEnvReview();
	const { revealed, setRevealed, pick } = useRevealedBaseline();
	const savedEnv = pick("env", data?.env);
	const usage = api.envTools.usage.useQuery(
		{ scope: "project", id: projectId },
		{ enabled: isOpen && view === "table" && !!projectId },
	);

	const completionSource = useEnvCompletionSource({
		includeShared: false,
		projectId,
	});
	const form = useForm<UpdateProject>({
		defaultValues: {
			env: data?.env ?? "",
		},
		resolver: zodResolver(updateProjectSchema),
	});
	const { revealNow, isRevealing } = useRevealIntoForm(form, {
		target: "project",
		id: projectId,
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

	const onSubmit = async (formData: UpdateProject) => {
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
			projectId: projectId,
		})
			.then(() => {
				if (revealed) setRevealed({ ...revealed, env: formData.env || "" });
				form.reset({ env: formData.env || "" });
				toast.success("Project env updated successfully");
				utils.project.all.invalidate();
				utils.project.one.invalidate({ projectId });
			})
			.catch(() => {
				toast.error("Error updating the env");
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
						<FileIcon className="size-4" />
						<span>Project variables</span>
					</DropdownMenuItem>
				)}
			</DialogTrigger>
			<DialogContent className="sm:max-w-6xl">
				{review.dialog}
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						Project variables
						<InfoTooltip
							content={
								<span>
									Reference these from a service as{" "}
									<code>DATABASE_URL=${"{{project.DATABASE_URL}}"}</code>
								</span>
							}
						/>
					</DialogTitle>
					<DialogDescription>
						Variables every service in this project can read, in every
						environment.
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
														projectId={projectId}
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
													/>
												) : (
													<CodeEditor
														completionSource={completionSource}
														lineWrapping
														language="properties"
														readOnly={!canWrite}
														wrapperClassName="h-140 font-mono"
														placeholder={`NODE_ENV=production
PORT=3000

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
