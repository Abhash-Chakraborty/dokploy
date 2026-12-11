import { Link } from "@tanstack/react-router";
import { ArrowLeft, KeyRound, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
} from "~/components/ui/command";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { api } from "~/utils/api";
import { SecretStatusBadge } from "./secret-status";

export interface SecretTargetProps {
	projectId?: string;
	environmentId?: string;
	currentEnv: string;
	onImport: (nextEnv: string) => void;
}

type ScopeType = "organization" | "project" | "environment";

const SCOPE_LABEL = {
	organization: "Organization",
	project: "Project",
	environment: "Environment",
} as const;

/** Sets KEY to the reference, replacing an existing KEY line if there is one. */
export const upsertEnvLine = (env: string, key: string, value: string) => {
	const lines = env.split("\n");
	const index = lines.findIndex((line) => {
		const trimmed = line.trim();
		return (
			!trimmed.startsWith("#") &&
			trimmed.includes("=") &&
			trimmed.slice(0, trimmed.indexOf("=")).trim() === key
		);
	});
	if (index >= 0) {
		lines[index] = `${key}=${value}`;
		return { env: lines.join("\n"), replaced: true };
	}
	const separator = env.length > 0 && !env.endsWith("\n") ? "\n" : "";
	return { env: `${env}${separator}${key}=${value}\n`, replaced: false };
};

const secretRef = (name: string) => `\${{secret.${name}}}`;

export const useVaultSecrets = (projectId?: string, environmentId?: string) =>
	api.vault.forScope.useQuery(
		{ projectId, environmentId },
		{ staleTime: 30_000 },
	);

export const VaultOffLink = () => (
	<Link
		to="/dashboard/vault"
		className="text-muted-foreground text-xs underline-offset-4 hover:text-foreground hover:underline"
	>
		Vault is off · Turn on
	</Link>
);

const CreateSecretForm = ({
	projectId,
	environmentId,
	currentEnv,
	onImport,
	onBack,
	onDone,
}: SecretTargetProps & { onBack?: () => void; onDone: () => void }) => {
	const utils = api.useUtils();
	const create = api.vault.create.useMutation();
	const [name, setName] = useState("");
	const [value, setValue] = useState("");
	const [scopeType, setScopeType] = useState<ScopeType>(
		environmentId ? "environment" : projectId ? "project" : "organization",
	);
	const scopeId =
		scopeType === "environment"
			? environmentId
			: scopeType === "project"
				? projectId
				: undefined;

	const submit = async () => {
		try {
			const secret = await create.mutateAsync({
				name,
				value,
				scopeType,
				scopeId,
			});
			const { env } = upsertEnvLine(
				currentEnv,
				secret.name,
				secretRef(secret.name),
			);
			onImport(env);
			await utils.vault.forScope.invalidate();
			toast.success(`Saved ${secret.name} and added it`);
			onDone();
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "Couldn't save the secret",
			);
		}
	};

	return (
		<form
			className="flex flex-col gap-3 p-3"
			onSubmit={(e) => {
				e.preventDefault();
				void submit();
			}}
		>
			<div className="flex items-center gap-2">
				{onBack && (
					<Button
						type="button"
						variant="ghost"
						size="icon"
						className="size-7"
						aria-label="Back to the list"
						onClick={onBack}
					>
						<ArrowLeft className="size-4" />
					</Button>
				)}
				<span className="font-medium text-sm">New secret</span>
			</div>
			<div className="flex flex-col gap-1.5">
				<Label htmlFor="new-secret-name">Name</Label>
				<Input
					id="new-secret-name"
					autoFocus
					value={name}
					placeholder="STRIPE_API_KEY"
					className="font-mono"
					onChange={(e) =>
						setName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_"))
					}
				/>
			</div>
			<div className="flex flex-col gap-1.5">
				<Label htmlFor="new-secret-value">Value</Label>
				<Textarea
					id="new-secret-value"
					value={value}
					rows={2}
					spellCheck={false}
					className="font-mono"
					onChange={(e) => setValue(e.target.value)}
				/>
			</div>
			<div className="flex flex-col gap-1.5">
				<Label>Visible to</Label>
				<Select
					value={scopeType}
					onValueChange={(v) => setScopeType(v as ScopeType)}
				>
					<SelectTrigger>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{environmentId && (
							<SelectItem value="environment">This environment</SelectItem>
						)}
						{projectId && <SelectItem value="project">This project</SelectItem>}
						<SelectItem value="organization">The whole organization</SelectItem>
					</SelectContent>
				</Select>
			</div>
			<p className="text-muted-foreground text-xs">
				The value is write-only once saved.
			</p>
			<Button
				type="submit"
				size="sm"
				isLoading={create.isPending}
				disabled={!name || !value}
			>
				Save and add
			</Button>
		</form>
	);
};

/** Pick a Vault secret, or create one, and write it into the env as a reference. */
export const SecretPickerPanel = ({
	startWith = "pick",
	onDone,
	...target
}: SecretTargetProps & {
	startWith?: "pick" | "create";
	onDone: () => void;
}) => {
	const [mode, setMode] = useState(startWith);
	const { data } = useVaultSecrets(target.projectId, target.environmentId);

	if (mode === "create")
		return (
			<CreateSecretForm
				{...target}
				onBack={startWith === "pick" ? () => setMode("pick") : undefined}
				onDone={onDone}
			/>
		);

	const secrets = data?.secrets ?? [];
	return (
		<Command>
			<CommandInput placeholder="Find a secret" />
			<CommandList>
				<CommandEmpty>
					{secrets.length === 0
						? "No secrets reach this service yet."
						: "No secret by that name."}
				</CommandEmpty>
				<CommandGroup>
					{secrets.map((secret) => (
						<CommandItem
							key={secret.id}
							value={`${secret.name} ${secret.description}`}
							onSelect={() => {
								const { env, replaced } = upsertEnvLine(
									target.currentEnv,
									secret.name,
									secretRef(secret.name),
								);
								target.onImport(env);
								onDone();
								toast.success(
									replaced
										? `${secret.name} now reads from the vault`
										: `Added ${secret.name}`,
								);
							}}
							className="flex items-start gap-2"
						>
							<div className="flex min-w-0 flex-1 flex-col">
								<code className="truncate font-mono text-[13px]">
									{secret.name}
								</code>
								<span className="truncate text-muted-foreground text-xs">
									{SCOPE_LABEL[secret.scopeType]}
									{secret.description ? ` · ${secret.description}` : ""}
								</span>
							</div>
							<SecretStatusBadge status={secret.status} />
						</CommandItem>
					))}
				</CommandGroup>
				<CommandSeparator />
				<CommandGroup forceMount>
					<CommandItem
						forceMount
						value="create a new secret"
						onSelect={() => setMode("create")}
					>
						<Plus className="size-4" />
						Create secret
					</CommandItem>
				</CommandGroup>
			</CommandList>
		</Command>
	);
};

export const SecretPicker = ({
	label = "Vault secret",
	...target
}: SecretTargetProps & { label?: string }) => {
	const [open, setOpen] = useState(false);
	const { data } = useVaultSecrets(target.projectId, target.environmentId);
	if (!data) return null;
	if (!data.enabled) return <VaultOffLink />;

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button type="button" variant="outline" size="sm">
					<KeyRound className="size-4" />
					{label}
				</Button>
			</PopoverTrigger>
			<PopoverContent
				className="w-[min(22rem,calc(100vw-2rem))] p-0"
				align="end"
			>
				<SecretPickerPanel {...target} onDone={() => setOpen(false)} />
			</PopoverContent>
		</Popover>
	);
};
