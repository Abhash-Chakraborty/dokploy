import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { Fingerprint } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { SocialSignInButton } from "~/components/abhash/auth/social-sign-in";
import {
	EmergencySignIn,
	SsoLogin,
	useSsoLoginConfig,
} from "~/components/abhash/auth/sso-login";
import { OnboardingLayout } from "~/components/layouts/onboarding-layout";
import { AlertBlock } from "~/components/shared/alert-block";
import { Logo } from "~/components/shared/logo";
import { Button } from "~/components/ui/button";
import { CardContent, CardDescription } from "~/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import {
	Form,
	FormControl,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "~/components/ui/form";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Separator } from "~/components/ui/separator";
import { authClient } from "~/lib/auth-client";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { useWhitelabelingPublic } from "~/utils/hooks/use-whitelabeling";

const LoginSchema = z.object({
	email: z.string().trim().email(),
	password: z.string().min(8),
});

const _TwoFactorSchema = z.object({
	code: z.string().min(6),
});

type LoginForm = z.infer<typeof LoginSchema>;

export const Route = createFileRoute("/")({
	validateSearch: (
		search: Record<string, unknown>,
	): { error?: string; error_description?: string } => ({
		error: typeof search.error === "string" ? search.error : undefined,
		error_description:
			typeof search.error_description === "string"
				? search.error_description
				: undefined,
	}),
	beforeLoad: async ({ context }) => {
		const isCloud = await context.trpc.settings.isCloud.fetch();
		if (!isCloud && !(await context.trpc.settings.isAdminPresent.fetch())) {
			throw redirect({ to: "/register" });
		}
		const session = await context.trpc.user.session.fetch().catch(() => null);
		if (session) {
			throw redirect({ to: "/dashboard/home" });
		}
		return { isCloud };
	},
	loader: async ({ context }) => {
		// Prefetched so the first paint has the branding and doesn't flash the
		// credential form when that method is disabled.
		const [, , socialProviders] = await Promise.all([
			context.trpc.whitelabeling.getPublic.prefetch(),
			context.trpc.settings.getAuthMethods.prefetch(),
			context.trpc.settings.getSocialProviders
				.fetch()
				.catch(() => ({ github: false, google: false })),
		]);
		return { IS_CLOUD: context.isCloud, socialProviders };
	},
	component: LoginPage,
});

function LoginPage() {
	return (
		<OnboardingLayout>
			<Home />
		</OnboardingLayout>
	);
}

function Home() {
	const { IS_CLOUD, socialProviders } = Route.useLoaderData();
	const { error: queryError, error_description: queryErrorDescription } =
		Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const { config: whitelabeling } = useWhitelabelingPublic();
	const { data: authMethods } = api.settings.getAuthMethods.useQuery();
	const sso = useSsoLoginConfig();
	// Default to enabled while loading so the form is never wrongly hidden.
	const methodEnabled = (key: keyof NonNullable<typeof authMethods>) =>
		authMethods ? authMethods[key] : true;
	const [isLoginLoading, setIsLoginLoading] = useState(false);
	const [isPasskeyLoading, setIsPasskeyLoading] = useState(false);
	const [isTwoFactorLoading, setIsTwoFactorLoading] = useState(false);
	const [isBackupCodeLoading, setIsBackupCodeLoading] = useState(false);
	const [isTwoFactor, setIsTwoFactor] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [twoFactorCode, setTwoFactorCode] = useState("");
	const [twoFactorCaret, setTwoFactorCaret] = useState(0);
	// Clamped so a caret left over from before the code was cleared can't point past it.
	const twoFactorCursor = Math.min(twoFactorCaret, twoFactorCode.length);
	const [isBackupCodeModalOpen, setIsBackupCodeModalOpen] = useState(false);
	const [backupCode, setBackupCode] = useState("");
	const [showForgotPassword, setShowForgotPassword] = useState(false);

	const hasCustomPasswordReset = !IS_CLOUD && !!whitelabeling?.supportEmail;
	const loginForm = useForm<LoginForm>({
		resolver: zodResolver(LoginSchema),
		defaultValues: {
			email: "",
			password: "",
		},
	});

	useEffect(() => {
		if (!queryError) return;

		const normalized = queryError.replace(/[+_]/g, " ").toLowerCase();

		setError(
			queryErrorDescription
				? queryErrorDescription
				: normalized.includes("account not linked")
					? "This account already exists but isn't linked to that sign-in provider yet. Contact your administrator to link it."
					: normalized.includes("account deactivated")
						? "Your account was deactivated after 6 months without an active plan. Contact sales at https://dokploy.com/contact to reactivate it."
						: normalized.includes("access denied")
							? "Access was denied by the identity provider."
							: "We couldn't complete sign-in. Please try again or contact your administrator.",
		);

		navigate({
			search: (prev) => ({
				...prev,
				error: undefined,
				error_description: undefined,
			}),
			replace: true,
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [queryError, queryErrorDescription]);

	// A full page load rather than a client navigation, so the dashboard starts
	// from the freshly set session cookie instead of racing it (the 2FA hang).
	const goToDashboard = () => {
		window.location.assign("/dashboard/home");
	};

	const onSubmit = async (values: LoginForm) => {
		setIsLoginLoading(true);
		try {
			const { data, error } = await authClient.signIn.email({
				email: values.email,
				password: values.password,
			});

			if (error) {
				const isEmailNotVerified =
					error.code === "EMAIL_NOT_VERIFIED" ||
					error.message?.toLowerCase().includes("email not verified");
				if (isEmailNotVerified) {
					const msg =
						"Your email is not verified. We've sent a new verification link to your email.";
					toast.info(msg);
					setError(msg);
					return;
				}
				toast.error(error.message);
				setError(error.message || "An error occurred while logging in");
				return;
			}

			if (data && "twoFactorRedirect" in data && data.twoFactorRedirect) {
				setTwoFactorCode("");
				setIsTwoFactor(true);
				toast.info("Please enter your 2FA code");
				return;
			}

			toast.success("Logged in successfully");
			goToDashboard();
		} catch {
			toast.error("An error occurred while logging in");
		} finally {
			setIsLoginLoading(false);
		}
	};
	const onPasskeySignIn = async () => {
		setIsPasskeyLoading(true);
		try {
			const { data, error } = await authClient.signIn.passkey();

			if (error) {
				const errorCode = "code" in error ? error.code : undefined;
				if (
					errorCode !== "AUTH_CANCELLED" &&
					errorCode !== "ERROR_CEREMONY_ABORTED"
				) {
					toast.error(error.message || "Failed to sign in with passkey");
					setError(error.message || "Failed to sign in with passkey");
				}
				return;
			}

			if (data) {
				toast.success("Logged in successfully");
				goToDashboard();
			}
		} catch {
			toast.error("An error occurred while signing in with passkey");
		} finally {
			setIsPasskeyLoading(false);
		}
	};

	const onTwoFactorSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (twoFactorCode.length !== 6) {
			toast.error("Please enter a valid 6-digit code");
			return;
		}
		await verifyTwoFactorCode(twoFactorCode);
	};

	const verifyTwoFactorCode = async (code: string) => {
		if (isTwoFactorLoading) return;

		setIsTwoFactorLoading(true);
		try {
			const { error } = await authClient.twoFactor.verifyTotp({ code });

			if (error) {
				toast.error(error.message);
				setError(error.message || "An error occurred while verifying 2FA code");
				return;
			}

			toast.success("Logged in successfully");
			goToDashboard();
		} catch {
			toast.error("An error occurred while verifying 2FA code");
		} finally {
			setIsTwoFactorLoading(false);
		}
	};

	const onBackupCodeSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (backupCode.length < 8) {
			toast.error("Please enter a valid backup code");
			return;
		}

		setIsBackupCodeLoading(true);
		try {
			const { error } = await authClient.twoFactor.verifyBackupCode({
				code: backupCode.trim(),
			});

			if (error) {
				toast.error(error.message);
				setError(
					error.message || "An error occurred while verifying backup code",
				);
				return;
			}

			toast.success("Logged in successfully");
			goToDashboard();
		} catch {
			toast.error("An error occurred while verifying backup code");
		} finally {
			setIsBackupCodeLoading(false);
		}
	};

	const showGithub =
		socialProviders.github && methodEnabled("github") && !sso.enforced;
	const showGoogle =
		socialProviders.google && methodEnabled("google") && !sso.enforced;
	const showPasskey = methodEnabled("passkey") && sso.allowPasskey;
	const showEmailPassword = methodEnabled("emailPassword");
	const hasAlternativeMethod = showGithub || showGoogle || showPasskey;

	const loginContent = (
		<div className="flex flex-col gap-6">
			<SsoLogin />
			{hasAlternativeMethod && (
				<div className="flex flex-col gap-2">
					{showGithub && <SocialSignInButton provider="github" />}
					{showGoogle && <SocialSignInButton provider="google" />}
					{showPasskey && (
						<Button
							type="button"
							variant="outline"
							className="w-full"
							onClick={onPasskeySignIn}
							isLoading={isPasskeyLoading}
						>
							<Fingerprint className="size-4" />
							Sign in with a passkey
						</Button>
					)}
				</div>
			)}
			{hasAlternativeMethod && showEmailPassword && (
				<div className="flex items-center gap-3">
					<Separator className="flex-1" />
					<span className="shrink-0 text-xs uppercase text-muted-foreground">
						Or continue with
					</span>
					<Separator className="flex-1" />
				</div>
			)}
			{showEmailPassword && (
				<EmergencySignIn enforced={sso.enforced}>
					<Form {...loginForm}>
						<form
							onSubmit={loginForm.handleSubmit(onSubmit)}
							className="space-y-4"
							id="login-form"
						>
							<FormField
								control={loginForm.control}
								name="email"
								render={({ field }) => (
									<FormItem>
										<FormLabel>Email</FormLabel>
										<FormControl>
											<Input placeholder="john@example.com" {...field} />
										</FormControl>
										<FormMessage />
									</FormItem>
								)}
							/>
							<FormField
								control={loginForm.control}
								name="password"
								render={({ field }) => (
									<FormItem>
										<FormLabel>Password</FormLabel>
										<FormControl>
											<Input
												type="password"
												placeholder="Enter your password"
												{...field}
											/>
										</FormControl>
										<FormMessage />
									</FormItem>
								)}
							/>
							<Button
								className="w-full"
								type="submit"
								isLoading={isLoginLoading}
							>
								Login
							</Button>
						</form>
					</Form>
				</EmergencySignIn>
			)}
		</div>
	);

	const forgotPasswordContent = (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-muted-foreground whitespace-pre-line">
				{whitelabeling?.passwordResetGuide ||
					"To reset your password, please contact your administrator. They will help you regain access to your account."}
			</p>
			<Button className="w-full" asChild>
				<a href={`mailto:${whitelabeling?.supportEmail}`}>Get Support</a>
			</Button>
		</div>
	);

	return (
		<>
			<div className="flex flex-col space-y-2 text-center">
				<h1 className="text-2xl font-semibold tracking-tight">
					<div className="flex flex-row items-center justify-center gap-2">
						<Logo
							className="size-12"
							logoUrl={
								whitelabeling?.loginLogoUrl ||
								whitelabeling?.logoUrl ||
								undefined
							}
							logoLightUrl={
								whitelabeling?.loginLogoLightUrl ||
								whitelabeling?.logoLightUrl ||
								undefined
							}
						/>
						{whitelabeling?.loginHeading || "Sign in"}
					</div>
				</h1>
				<p className="text-sm text-muted-foreground">
					{whitelabeling?.loginSubheading ||
						(sso.providers.length > 0
							? "Sign in to continue"
							: "Enter your email and password to sign in")}
				</p>
			</div>
			{error && (
				<AlertBlock type="error" className="my-2">
					<span>{error}</span>
				</AlertBlock>
			)}
			<CardContent className="p-0">
				{!isTwoFactor ? (
					showForgotPassword ? (
						forgotPasswordContent
					) : (
						loginContent
					)
				) : (
					<>
						<form
							method="post"
							onSubmit={onTwoFactorSubmit}
							className="space-y-4"
							id="two-factor-form"
							autoComplete="on"
						>
							<div className="flex flex-col gap-2">
								<Label htmlFor="totp-code">2FA Code</Label>
								{/* Visible input so password managers can autofill it */}
								<div className="group relative isolate w-56">
									<Input
										id="totp-code"
										name="totp"
										value={twoFactorCode}
										onChange={(e) => {
											const code = e.target.value.replace(/\D/g, "");
											setTwoFactorCode(code);
											setTwoFactorCaret(e.target.selectionStart ?? code.length);
											if (code.length === 6) verifyTwoFactorCode(code);
										}}
										onSelect={(e) =>
											setTwoFactorCaret(e.currentTarget.selectionStart ?? 0)
										}
										autoComplete="one-time-code"
										inputMode="numeric"
										maxLength={6}
										readOnly={isTwoFactorLoading}
										autoFocus
										className={cn(
											"h-8 border-0 py-0 pr-0 pl-[calc((2rem_-_1ch)/2)] font-mono text-base tracking-[calc(2rem_-_1ch)] focus-visible:ring-0 md:text-base dark:bg-transparent",
											twoFactorCursor === 6 && "caret-transparent",
										)}
									/>
									<div
										aria-hidden
										className="pointer-events-none absolute inset-y-0 left-0 -z-10 flex"
									>
										{[0, 1, 2, 3, 4, 5].map((slot) => (
											<div
												key={slot}
												data-active={slot === Math.min(twoFactorCursor, 5)}
												className="relative size-8 border-y border-r border-input first:rounded-l-lg first:border-l last:rounded-r-lg dark:bg-input/30 group-focus-within:data-[active=true]:z-10 group-focus-within:data-[active=true]:border-ring group-focus-within:data-[active=true]:ring-3 group-focus-within:data-[active=true]:ring-ring/50"
											/>
										))}
									</div>
								</div>
								<CardDescription>
									Enter the 6-digit code from your authenticator app
								</CardDescription>
								<button
									type="button"
									onClick={() => setIsBackupCodeModalOpen(true)}
									className="text-sm text-muted-foreground hover:underline self-start mt-2"
								>
									Lost access to your authenticator app?
								</button>
							</div>

							<div className="flex gap-4">
								<Button
									variant="outline"
									className="w-full"
									type="button"
									onClick={() => {
										setIsTwoFactor(false);
										setTwoFactorCode("");
									}}
								>
									Back
								</Button>
								<Button
									className="w-full"
									type="submit"
									isLoading={isTwoFactorLoading}
								>
									Verify
								</Button>
							</div>
						</form>

						<Dialog
							open={isBackupCodeModalOpen}
							onOpenChange={setIsBackupCodeModalOpen}
						>
							<DialogContent>
								<DialogHeader>
									<DialogTitle>Enter Backup Code</DialogTitle>
									<DialogDescription>
										Enter one of your backup codes to access your account
									</DialogDescription>
								</DialogHeader>

								<form onSubmit={onBackupCodeSubmit} className="space-y-4">
									<div className="flex flex-col gap-2">
										<Label>Backup Code</Label>
										<Input
											value={backupCode}
											onChange={(e) => setBackupCode(e.target.value)}
											placeholder="Enter your backup code"
											className="font-mono"
										/>
										<CardDescription>
											Enter one of the backup codes you received when setting up
											2FA
										</CardDescription>
									</div>

									<div className="flex gap-4">
										<Button
											variant="outline"
											className="w-full"
											type="button"
											onClick={() => {
												setIsBackupCodeModalOpen(false);
												setBackupCode("");
											}}
										>
											Cancel
										</Button>
										<Button
											className="w-full"
											type="submit"
											isLoading={isBackupCodeLoading}
										>
											Verify
										</Button>
									</div>
								</form>
							</DialogContent>
						</Dialog>
					</>
				)}

				<div className="flex flex-row justify-between flex-wrap">
					<div className="mt-4 text-center text-sm flex flex-row justify-center gap-2">
						{IS_CLOUD && (
							<Link
								className="hover:underline text-muted-foreground"
								to="/register"
							>
								Create an account
							</Link>
						)}
					</div>

					<div className="mt-4 text-sm flex flex-row justify-center gap-2">
						{IS_CLOUD ? (
							<Link
								className="hover:underline text-muted-foreground"
								to="/send-reset-password"
							>
								Lost your password?
							</Link>
						) : hasCustomPasswordReset && !isTwoFactor ? (
							<button
								type="button"
								className="hover:underline text-muted-foreground"
								onClick={() => setShowForgotPassword((prev) => !prev)}
							>
								{showForgotPassword
									? "Go back to login"
									: "Lost your password?"}
							</button>
						) : !hasCustomPasswordReset ? (
							<a
								className="hover:underline text-muted-foreground"
								href="https://docs.dokploy.com/docs/core/reset-password"
								target="_blank"
								rel="noreferrer"
							>
								Lost your password?
							</a>
						) : null}
					</div>
				</div>
				<div className="p-2" />
			</CardContent>
		</>
	);
}
