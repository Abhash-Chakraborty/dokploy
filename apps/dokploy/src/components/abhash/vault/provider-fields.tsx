import type { UseFormReturn } from "react-hook-form";
import { AlertBlock } from "~/components/shared/alert-block";
import {
	FormControl,
	FormDescription,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "~/components/ui/form";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { RadioGroup, RadioGroupItem } from "~/components/ui/radio-group";

/** Provider types this fork adds to upstream's provider form. */
export const EXTRA_PROVIDER_LABELS = {
	onepassword: "1Password",
	bitwarden: "Bitwarden Secrets Manager",
	vaultwarden: "Vaultwarden",
} as const;

export type ExtraProviderType = keyof typeof EXTRA_PROVIDER_LABELS;

export const EXTRA_DEFAULTS = {
	opAuthType: "service-account" as "service-account" | "connect",
	opConnectUrl: "",
	opToken: "",
	opEnvironmentId: "",
	bwsAccessToken: "",
	bwsIdentityUrl: "https://identity.bitwarden.com",
	bwsApiUrl: "https://api.bitwarden.com",
	bwsProjectId: "",
	vwServerUrl: "",
	vwClientId: "",
	vwClientSecret: "",
	vwEmail: "",
	vwMasterPassword: "",
};

export type ExtraFields = typeof EXTRA_DEFAULTS;

export const EXTRA_URL_FIELDS: Record<
	ExtraProviderType,
	(keyof ExtraFields)[]
> = {
	onepassword: ["opConnectUrl"],
	bitwarden: ["bwsIdentityUrl", "bwsApiUrl"],
	vaultwarden: ["vwServerUrl"],
};

export const EXTRA_REQUIRED: Record<
	ExtraProviderType,
	[keyof ExtraFields, string][]
> = {
	onepassword: [["opToken", "Token is required"]],
	bitwarden: [
		["bwsAccessToken", "Access token is required"],
		["bwsIdentityUrl", "Identity URL is required"],
		["bwsApiUrl", "API URL is required"],
	],
	vaultwarden: [
		["vwServerUrl", "Server URL is required"],
		["vwClientId", "Client ID is required"],
		["vwClientSecret", "Client secret is required"],
		["vwEmail", "Email is required"],
		["vwMasterPassword", "Master password is required"],
	],
};

/** The required fields, some of which depend on choices made in the form. */
export const extraRequired = (
	providerType: ExtraProviderType,
	data: ExtraFields,
): [keyof ExtraFields, string][] =>
	providerType === "onepassword" && data.opAuthType === "connect"
		? [
				...EXTRA_REQUIRED.onepassword,
				["opConnectUrl", "Connect server URL is required"],
			]
		: EXTRA_REQUIRED[providerType];

export const buildExtraConfig = (
	providerType: ExtraProviderType,
	data: ExtraFields,
) => {
	switch (providerType) {
		case "onepassword":
			return data.opAuthType === "connect"
				? {
						providerType,
						authType: "connect" as const,
						connectUrl: data.opConnectUrl,
						token: data.opToken,
					}
				: {
						providerType,
						authType: "service-account" as const,
						token: data.opToken,
						environmentId: data.opEnvironmentId.trim() || undefined,
					};
		case "bitwarden":
			return {
				providerType,
				accessToken: data.bwsAccessToken,
				identityUrl: data.bwsIdentityUrl || EXTRA_DEFAULTS.bwsIdentityUrl,
				apiUrl: data.bwsApiUrl || EXTRA_DEFAULTS.bwsApiUrl,
				projectId: data.bwsProjectId || undefined,
			};
		case "vaultwarden":
			return {
				providerType,
				serverUrl: data.vwServerUrl,
				clientId: data.vwClientId,
				clientSecret: data.vwClientSecret,
				email: data.vwEmail,
				masterPassword: data.vwMasterPassword,
			};
	}
};

type StoredConfig =
	| {
			providerType: "onepassword";
			authType?: "service-account" | "connect";
			connectUrl?: string;
			token: string;
			environmentId?: string;
	  }
	| {
			providerType: "bitwarden";
			accessToken: string;
			identityUrl: string;
			apiUrl: string;
			projectId?: string;
	  }
	| {
			providerType: "vaultwarden";
			serverUrl: string;
			clientId: string;
			clientSecret: string;
			email: string;
			masterPassword: string;
	  }
	| { providerType: string };

export const extraResetValues = (
	config: StoredConfig,
): Partial<ExtraFields> => {
	if (config.providerType === "onepassword" && "token" in config) {
		const authType =
			"authType" in config && config.authType === "service-account"
				? "service-account"
				: "connect";
		return {
			opAuthType: authType,
			opConnectUrl: ("connectUrl" in config && config.connectUrl) || "",
			opToken: config.token,
			opEnvironmentId:
				("environmentId" in config && config.environmentId) || "",
		};
	}
	if (config.providerType === "bitwarden" && "accessToken" in config) {
		return {
			bwsAccessToken: config.accessToken,
			bwsIdentityUrl: config.identityUrl,
			bwsApiUrl: config.apiUrl,
			bwsProjectId: config.projectId ?? "",
		};
	}
	if (config.providerType === "vaultwarden" && "serverUrl" in config) {
		return {
			vwServerUrl: config.serverUrl,
			vwClientId: config.clientId,
			vwClientSecret: config.clientSecret,
			vwEmail: config.email,
			vwMasterPassword: config.masterPassword,
		};
	}
	return {};
};

const Text = ({
	form,
	name,
	label,
	placeholder,
	secret,
	description,
}: {
	// The host form's type lives in upstream's component; only these fields are touched here.
	form: UseFormReturn<any>;
	name: keyof ExtraFields;
	label: string;
	placeholder?: string;
	secret?: boolean;
	description?: React.ReactNode;
}) => (
	<FormField
		control={form.control}
		name={name}
		render={({ field }) => (
			<FormItem>
				<FormLabel>{label}</FormLabel>
				<FormControl>
					<Input
						type={secret ? "password" : "text"}
						autoComplete="off"
						placeholder={placeholder}
						{...field}
					/>
				</FormControl>
				{description && <FormDescription>{description}</FormDescription>}
				<FormMessage />
			</FormItem>
		)}
	/>
);

export const ExtraProviderFields = ({
	form,
	providerType,
}: {
	form: UseFormReturn<any>;
	providerType: string;
}) => {
	if (providerType === "onepassword") {
		const connect = form.watch("opAuthType") === "connect";
		const environment = !connect && !!form.watch("opEnvironmentId")?.trim();
		return (
			<>
				<FormField
					control={form.control}
					name="opAuthType"
					render={({ field }) => (
						<FormItem>
							<FormLabel>Sign in with</FormLabel>
							<FormControl>
								<RadioGroup
									value={field.value}
									onValueChange={field.onChange}
									className="grid gap-2 sm:grid-cols-2"
								>
									{(
										[
											[
												"service-account",
												"Service account token",
												"Just the token. Recommended.",
											],
											[
												"connect",
												"Connect server",
												"If you already run 1Password Connect.",
											],
										] as const
									).map(([value, title, hint]) => (
										<Label
											key={value}
											className="flex cursor-pointer items-start gap-3 rounded-md border p-3 font-normal has-[[data-state=checked]]:border-primary"
										>
											<RadioGroupItem value={value} className="mt-0.5" />
											<span className="grid gap-0.5">
												<span className="font-medium">{title}</span>
												<span className="text-muted-foreground text-xs">
													{hint}
												</span>
											</span>
										</Label>
									))}
								</RadioGroup>
							</FormControl>
						</FormItem>
					)}
				/>
				{connect && (
					<Text
						form={form}
						name="opConnectUrl"
						label="Connect server URL"
						placeholder="http://op-connect:8080"
					/>
				)}
				<Text
					form={form}
					name="opToken"
					label={connect ? "Access token" : "Service account token"}
					placeholder={connect ? undefined : "ops_..."}
					secret
					description={
						connect ? undefined : (
							<>
								In 1Password: Developer → Service Accounts → New. Give it access
								to the vaults Dokploy should use (read, plus write if Dokploy
								keeps a copy there).{" "}
								<a
									className="underline"
									href="https://www.1password.dev/service-accounts/get-started/"
									target="_blank"
									rel="noreferrer"
								>
									How to create one
								</a>
							</>
						)
					}
				/>
				{!connect && (
					<Text
						form={form}
						name="opEnvironmentId"
						label="Environment ID (optional)"
						description="Reads the variables of one 1Password Environment instead of vault items."
					/>
				)}
				<FormDescription>
					{environment ? (
						<>
							Reference format: <code>{"${{vault.<name>.VARIABLE}}"}</code>.
						</>
					) : (
						<>
							Reference format:{" "}
							<code>{"${{vault.<name>.vault/item/field}}"}</code>, or{" "}
							<code>vault/item/section/field</code>. An <code>op://</code>{" "}
							prefix is fine.
						</>
					)}
				</FormDescription>
			</>
		);
	}
	if (providerType === "bitwarden") {
		return (
			<>
				<Text
					form={form}
					name="bwsAccessToken"
					label="Machine account access token"
					secret
				/>
				<Text
					form={form}
					name="bwsProjectId"
					label="Project ID (optional)"
					description="Where secrets are looked up by key. Without it, the whole organization."
				/>
				<div className="grid gap-4 sm:grid-cols-2">
					<Text form={form} name="bwsIdentityUrl" label="Identity URL" />
					<Text form={form} name="bwsApiUrl" label="API URL" />
				</div>
				<FormDescription>
					Reference a secret by id with <code>{"${{vault.<name>.<id>}}"}</code>{" "}
					or by key with <code>KEY</code> or <code>project-id/KEY</code>. A{" "}
					<code>bws://</code> prefix is fine. EU accounts use
					identity.bitwarden.eu and api.bitwarden.eu.
				</FormDescription>
			</>
		);
	}
	if (providerType === "vaultwarden") {
		return (
			<>
				<AlertBlock type="warning">
					Vault items are end-to-end encrypted, so an API key can fetch them but
					not open them. Dokploy also needs the account's master password,
					stored encrypted. Use a dedicated account that holds only deploy
					secrets. Accounts on Argon2id need to switch to PBKDF2.
				</AlertBlock>
				<Text
					form={form}
					name="vwServerUrl"
					label="Server URL"
					placeholder="https://vault.example.com"
				/>
				<div className="grid gap-4 sm:grid-cols-2">
					<Text
						form={form}
						name="vwClientId"
						label="API key client ID"
						placeholder="user.…"
					/>
					<Text
						form={form}
						name="vwClientSecret"
						label="API key client secret"
						secret
					/>
				</div>
				<div className="grid gap-4 sm:grid-cols-2">
					<Text form={form} name="vwEmail" label="Account email" />
					<Text
						form={form}
						name="vwMasterPassword"
						label="Master password"
						secret
					/>
				</div>
				<FormDescription>
					Reference format: <code>{"${{vault.<name>.<item>/<field>}}"}</code>.
					Fields are password, username, notes, uri, totp or a custom field
					name. A <code>vw://</code> prefix is fine.
				</FormDescription>
			</>
		);
	}
	return null;
};
