import { KeyRound } from "lucide-react";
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
} from "~/components/ui/command";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { api } from "~/utils/api";
import { SecretStatusBadge } from "./secret-status";

interface Props {
	projectId?: string;
	environmentId?: string;
	currentEnv: string;
	onImport: (nextEnv: string) => void;
}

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

export const SecretPicker = ({
	projectId,
	environmentId,
	currentEnv,
	onImport,
}: Props) => {
	const [open, setOpen] = useState(false);
	const { data } = api.vault.forScope.useQuery(
		{ projectId, environmentId },
		{ staleTime: 30_000 },
	);
	if (!data?.enabled) return null;

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button type="button" variant="outline" size="sm">
					<KeyRound className="size-4" />
					Vault secret
				</Button>
			</PopoverTrigger>
			<PopoverContent
				className="w-[min(22rem,calc(100vw-2rem))] p-0"
				align="end"
			>
				<Command>
					<CommandInput placeholder="Find a secret" />
					<CommandList>
						<CommandEmpty>
							{data.secrets.length === 0
								? "No secrets reach this service yet. Add one on the Vault page."
								: "No secret by that name."}
						</CommandEmpty>
						<CommandGroup>
							{data.secrets.map((secret) => (
								<CommandItem
									key={secret.id}
									value={`${secret.name} ${secret.description}`}
									onSelect={() => {
										const { env, replaced } = upsertEnvLine(
											currentEnv,
											secret.name,
											`\${{secret.${secret.name}}}`,
										);
										onImport(env);
										setOpen(false);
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
										<span className="truncate text-xs text-muted-foreground">
											{SCOPE_LABEL[secret.scopeType]}
											{secret.description ? ` · ${secret.description}` : ""}
										</span>
									</div>
									<SecretStatusBadge status={secret.status} />
								</CommandItem>
							))}
						</CommandGroup>
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
};
