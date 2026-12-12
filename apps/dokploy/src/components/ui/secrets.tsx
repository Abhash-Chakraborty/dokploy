import type { CompletionSource } from "@codemirror/autocomplete";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";
import { useFormContext } from "react-hook-form";
import type { CopySource } from "~/components/abhash/env-table/copy-from-environment";
import {
	EnvTable,
	type EnvUsage,
} from "~/components/abhash/env-table/env-table";
import { EnvViewToggle } from "~/components/abhash/env-table/env-view-toggle";
import {
	type RevealConfig,
	useEnvView,
	useRevealIntoForm,
} from "~/components/abhash/env-table/use-env-reveal";
import { ResolvedPreview } from "~/components/abhash/vault/resolved-preview";
import { SecretsMenu } from "~/components/abhash/vault/secrets-menu";
import { CodeEditor } from "~/components/shared/code-editor";
import {
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import {
	FormControl,
	FormField,
	FormItem,
	FormMessage,
} from "~/components/ui/form";
import { Toggle } from "~/components/ui/toggle";

interface Props {
	name: string;
	title: string;
	description: ReactNode;
	placeholder: string;
	completionSource?: CompletionSource;
	projectId?: string;
	environmentId?: string;
	preview?: { serviceType: "application"; serviceId: string };
	reveal?: RevealConfig;
	usage?: EnvUsage;
	copySource?: CopySource;
}

export const Secrets = (props: Props) => {
	const [isVisible, setIsVisible] = useState(true);
	const form = useFormContext<Record<string, string>>();
	const [view, setView] = useEnvView();
	const { revealNow, isRevealing } = useRevealIntoForm(form, props.reveal);

	const onVisibilityChange = async (hidden: boolean) => {
		if (!hidden) await revealNow();
		setIsVisible(hidden);
	};

	return (
		<>
			<CardHeader className="flex w-full flex-col gap-3 px-0 sm:flex-row sm:items-center sm:justify-between">
				<div>
					<CardTitle className="text-xl">{props.title}</CardTitle>
					<CardDescription>{props.description}</CardDescription>
				</div>

				<div className="flex flex-wrap items-center justify-end gap-2">
					{props.preview && <ResolvedPreview {...props.preview} />}
					<SecretsMenu
						projectId={props.projectId}
						environmentId={props.environmentId}
						currentEnv={form.watch(props.name) ?? ""}
						onImport={(next) =>
							form.setValue(props.name, next, { shouldDirty: true })
						}
					/>
					<EnvViewToggle view={view} onChange={setView} />
					{view === "raw" && (
						<Toggle
							aria-label={isVisible ? "Show values" : "Hide values"}
							pressed={isVisible}
							disabled={isRevealing}
							onPressedChange={onVisibilityChange}
						>
							{isVisible ? (
								<EyeOffIcon className="h-4 w-4 text-muted-foreground" />
							) : (
								<EyeIcon className="h-4 w-4 text-muted-foreground" />
							)}
						</Toggle>
					)}
				</div>
			</CardHeader>
			<CardContent className="w-full space-y-4 p-0">
				<FormField
					control={form.control}
					name={props.name}
					render={({ field }) => (
						<FormItem className="w-full">
							<FormControl>
								{view === "table" ? (
									<EnvTable
										value={field.value ?? ""}
										onChange={field.onChange}
										onReveal={revealNow}
										isRevealing={isRevealing}
										usage={props.usage}
										copySource={props.copySource}
									/>
								) : (
									<CodeEditor
										style={
											{
												WebkitTextSecurity: isVisible ? "disc" : null,
											} as CSSProperties
										}
										language="properties"
										completionSource={props.completionSource}
										disabled={isVisible}
										lineWrapping
										placeholder={props.placeholder}
										className="h-96 font-mono"
										{...field}
									/>
								)}
							</FormControl>

							<FormMessage />
						</FormItem>
					)}
				/>
			</CardContent>
		</>
	);
};
