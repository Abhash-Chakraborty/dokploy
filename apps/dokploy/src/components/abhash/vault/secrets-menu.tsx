import { Link } from "@tanstack/react-router";
import { ChevronDown, Download, KeyRound, Plus, Power } from "lucide-react";
import { useState } from "react";
import {
	useVaultImportProviders,
	VaultImportDialog,
} from "~/components/shared/vault-import-dialog";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import {
	SecretPickerPanel,
	type SecretTargetProps,
	useVaultSecrets,
} from "./secret-picker";

/**
 * One "Secrets" button for an env editor: reference a Vault secret, create
 * one, or import from an external vault provider.
 */
export const SecretsMenu = (props: SecretTargetProps) => {
	const [panel, setPanel] = useState<"pick" | "create" | null>(null);
	const [importing, setImporting] = useState(false);
	const { data: vault } = useVaultSecrets(props.projectId, props.environmentId);
	const providers = useVaultImportProviders(
		props.projectId,
		props.environmentId,
	);
	const canImport = !!props.projectId && providers.length > 0;
	if (!vault) return null;

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button type="button" variant="outline" size="sm">
						<KeyRound className="size-4" />
						Secrets
						<ChevronDown className="size-3.5 text-muted-foreground" />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-60">
					{vault.enabled ? (
						<>
							<DropdownMenuItem onSelect={() => setPanel("pick")}>
								<KeyRound className="size-4" />
								Use a Vault secret
							</DropdownMenuItem>
							<DropdownMenuItem onSelect={() => setPanel("create")}>
								<Plus className="size-4" />
								Create a secret
							</DropdownMenuItem>
						</>
					) : (
						<DropdownMenuItem asChild>
							<Link to="/dashboard/vault">
								<Power className="size-4" />
								Vault is off · Turn on
							</Link>
						</DropdownMenuItem>
					)}
					{canImport && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuItem onSelect={() => setImporting(true)}>
								<Download className="size-4" />
								Import from an external vault
							</DropdownMenuItem>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<Dialog open={!!panel} onOpenChange={(open) => !open && setPanel(null)}>
				<DialogContent className="overflow-hidden p-0 sm:max-w-md">
					<DialogHeader className="sr-only">
						<DialogTitle>
							{panel === "create" ? "Create a secret" : "Use a Vault secret"}
						</DialogTitle>
						<DialogDescription>
							Adds a reference to the secret to these variables.
						</DialogDescription>
					</DialogHeader>
					{panel && (
						<SecretPickerPanel
							key={panel}
							{...props}
							startWith={panel}
							onDone={() => setPanel(null)}
						/>
					)}
				</DialogContent>
			</Dialog>
			{canImport && (
				<VaultImportDialog
					{...props}
					open={importing}
					onOpenChange={setImporting}
				/>
			)}
		</>
	);
};
