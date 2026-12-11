import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Bento, SettingRow, Tile } from "~/components/shared/layout";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

type AuthMethods = {
	emailPassword: boolean;
	github: boolean;
	google: boolean;
	passkey: boolean;
};

const METHODS: {
	key: keyof AuthMethods;
	label: string;
	description: string;
}[] = [
	{
		key: "emailPassword",
		label: "Email and password",
		description: "Sign in with email and password.",
	},
	{
		key: "github",
		label: "GitHub",
		description: "Sign in with a GitHub account.",
	},
	{
		key: "google",
		label: "Google",
		description: "Sign in with a Google account.",
	},
	{
		key: "passkey",
		label: "Passkey",
		description: "Sign in with a device passkey (WebAuthn).",
	},
];

/**
 * Per-method login toggles. The account owner can enable/disable email+pw,
 * GitHub, Google and passkey logins. At least one method must stay enabled
 * (enforced both here and server-side).
 */
export const LoginMethods = () => {
	const utils = api.useUtils();
	const { data, isLoading } = api.settings.getAuthMethods.useQuery();
	const { mutateAsync, isPending } =
		api.settings.updateAuthMethods.useMutation();
	const [methods, setMethods] = useState<AuthMethods | null>(null);

	useEffect(() => {
		if (data) setMethods(data as AuthMethods);
	}, [data]);

	const handleToggle = async (key: keyof AuthMethods, checked: boolean) => {
		if (!methods) return;
		const next = { ...methods, [key]: checked };
		if (!Object.values(next).some(Boolean)) {
			toast.error("At least one login method must remain enabled");
			return;
		}
		const prev = methods;
		setMethods(next);
		try {
			await mutateAsync({ authMethodsConfig: next });
			await utils.settings.getAuthMethods.invalidate();
			toast.success("Login methods updated");
		} catch (error) {
			setMethods(prev);
			toast.error(error instanceof Error ? error.message : "Failed to update");
		}
	};

	return (
		<Bento>
			<Tile
				span={12}
				title="Login methods"
				description="Control which sign-in methods are available. At least one must stay enabled."
			>
				<div className="grid gap-x-8 @3xl/bento:grid-cols-2 @5xl/bento:grid-cols-4">
					{isLoading || !methods
						? METHODS.map((m) => (
								<div
									key={m.key}
									aria-hidden
									className="flex items-start justify-between gap-6 py-2"
								>
									<div className="flex flex-col gap-1.5 pt-0.5">
										<Skeleton className="h-3.5 w-24" />
										<Skeleton className="h-3 w-40 opacity-70" />
									</div>
									<Skeleton className="h-5 w-9 rounded-full" />
								</div>
							))
						: METHODS.map((m) => (
								<SettingRow
									key={m.key}
									className="py-2"
									htmlFor={`auth-${m.key}`}
									label={m.label}
									description={m.description}
									control={
										<Switch
											id={`auth-${m.key}`}
											checked={methods[m.key]}
											disabled={isPending}
											onCheckedChange={(checked) =>
												handleToggle(m.key, checked)
											}
										/>
									}
								/>
							))}
				</div>
			</Tile>
		</Bento>
	);
};
