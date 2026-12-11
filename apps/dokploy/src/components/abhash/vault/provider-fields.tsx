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

/** Provider types this fork adds to upstream's provider form. */
export const EXTRA_PROVIDER_LABELS = {
	onepassword: "1Password Connect",
	bitwarden: "Bitwarden Secrets Manager",
	vaultwarden: "Vaultwarden",
} as const;

export type ExtraProviderType = keyof typeof EXTRA_PROVIDER_LABELS;

export const EXTRA_DEFAULTS = {
	opConnectUrl: "",
	opToken: "",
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
	onepassword: [
		["opConnectUrl", "Connect server URL is required"],
		["opToken", "Access token is required"],
	],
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

export const buildExtraConfig = (
	providerType: ExtraProviderType,
	data: ExtraFields,
) => {
	switch (providerType) {
		case "onepassword":
			return {
				providerType,
				connectUrl: data.opConnectUrl,
				token: data.opToken,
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
	| { providerType: "onepassword"; connectUrl: string; token: string }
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
	if (config.providerType === "onepassword" && "connectUrl" in config) {
		return { opConnectUrl: config.connectUrl, opToken: config.token };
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
		return (
			<>
				<AlertBlock type="info">
					Dokploy talks to a 1Password Connect server over its REST API. A
					service account token on its own needs the 1Password CLI or SDK, which
					Dokploy does not ship, so run Connect and use its access token.
				</AlertBlock>
				<Text
					form={form}
					name="opConnectUrl"
					label="Connect server URL"
					placeholder="http://op-connect:8080"
				/>
				<Text form={form} name="opToken" label="Access token" secret />
				<FormDescription>
					Reference format: <code>{"${{vault.<name>.vault/item/field}}"}</code>,
					or <code>vault/item/section/field</code>. An <code>op://</code> prefix
					is fine.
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
