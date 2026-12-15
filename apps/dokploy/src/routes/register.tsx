import {
	STRONG_PASSWORD_MESSAGE,
	STRONG_PASSWORD_REGEX,
} from "@dokploy/server/utils/password-validation";
import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { useQueryClient } from "@tanstack/react-query";
import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { SocialSignInButton } from "~/components/abhash/auth/social-sign-in";
import {
	AuthHeading,
	AuthLinks,
	OnboardingLayout,
} from "~/components/layouts/onboarding-layout";
import { AlertBlock } from "~/components/shared/alert-block";
import { Button } from "~/components/ui/button";
import {
	Form,
	FormControl,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "~/components/ui/form";
import { Input } from "~/components/ui/input";
import { Separator } from "~/components/ui/separator";
import { pushToDataLayer } from "~/lib/analytics";
import { authClient } from "~/lib/auth-client";
import { useWhitelabelingPublic } from "~/utils/hooks/use-whitelabeling";

const registerSchema = z
	.object({
		name: z.string().min(1, {
			message: "First name is required",
		}),
		lastName: z.string().min(1, {
			message: "Last name is required",
		}),
		email: z
			.string()
			.trim()
			.min(1, {
				message: "Email is required",
			})
			.email({
				message: "Email must be a valid email",
			}),
		password: z
			.string()
			.min(1, {
				message: "Password is required",
			})
			.regex(STRONG_PASSWORD_REGEX, STRONG_PASSWORD_MESSAGE),
		confirmPassword: z
			.string()
			.min(1, {
				message: "Password is required",
			})
			.refine(
				(confirmPassword) =>
					confirmPassword === "" || confirmPassword.length >= 8,
				{
					message: "Password must be at least 8 characters",
				},
			),
	})
	.refine((data) => data.password === data.confirmPassword, {
		message: "Passwords do not match",
		path: ["confirmPassword"],
	});

type Register = z.infer<typeof registerSchema>;

export const Route = createFileRoute("/register")({
	beforeLoad: async ({ context }) => {
		const isCloud = await context.trpc.settings.isCloud.fetch();
		if (isCloud) {
			const session = await context.trpc.user.session.fetch().catch(() => null);
			if (session) {
				throw redirect({ to: "/dashboard/home" });
			}
		} else if (await context.trpc.settings.isAdminPresent.fetch()) {
			throw redirect({ to: "/" });
		}
		return { isCloud };
	},
	loader: async ({ context }) => {
		await context.trpc.whitelabeling.getPublic.prefetch();
		return { isCloud: context.isCloud };
	},
	component: RegisterPage,
});

function RegisterPage() {
	return (
		<OnboardingLayout>
			<Register />
		</OnboardingLayout>
	);
}

const Register = () => {
	const { isCloud } = Route.useLoaderData();
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const { config: whitelabeling } = useWhitelabelingPublic();
	const [isError, setIsError] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [data, setData] = useState<any>(null);

	const form = useForm<Register>({
		defaultValues: {
			name: "",
			lastName: "",
			email: "",
			password: "",
			confirmPassword: "",
		},
		resolver: zodResolver(registerSchema),
	});

	useEffect(() => {
		form.reset();
	}, [form, form.reset, form.formState.isSubmitSuccessful]);

	const onSubmit = async (values: Register) => {
		const { data, error } = await authClient.signUp.email({
			email: values.email,
			password: values.password,
			name: values.name,
			lastName: values.lastName,
		});

		if (error) {
			setIsError(true);
			setError(error.message || "An error occurred");
		} else {
			toast.success("User registered successfully", {
				duration: 2000,
			});
			if (!isCloud) {
				await queryClient.invalidateQueries({ refetchType: "none" });
				navigate({ to: "/" });
			} else {
				pushToDataLayer("sign_up", { method: "email" });
				setData(data);
			}
		}
	};
	return (
		<>
			<AuthHeading
				title={
					isCloud
						? `Create your ${whitelabeling?.appName || "Dokploy"} account`
						: "Set up the server"
				}
				description={
					isCloud
						? "Deploy apps to a server you own. Setup takes about 5 minutes."
						: "Create the admin account for this server."
				}
			/>
			{isError && <AlertBlock type="error">{error}</AlertBlock>}
			{isCloud && data && (
				<AlertBlock type="success">
					Registered. Check your inbox or spam folder to confirm your account.
				</AlertBlock>
			)}
			{isCloud && (
				<div className="flex flex-col gap-3">
					<div className="flex flex-col gap-2">
						<SocialSignInButton provider="github" />
						<SocialSignInButton provider="google" />
					</div>
					<div className="flex items-center gap-3">
						<Separator className="flex-1" />
						<span className="shrink-0 text-xs text-muted-foreground">
							or register with email
						</span>
						<Separator className="flex-1" />
					</div>
				</div>
			)}
			<Form {...form}>
				<form
					method="post"
					onSubmit={form.handleSubmit(onSubmit)}
					className="flex flex-col gap-4"
				>
					<div className="grid grid-cols-2 gap-3">
						<FormField
							control={form.control}
							name="name"
							render={({ field }) => (
								<FormItem>
									<FormLabel>First name</FormLabel>
									<FormControl>
										<Input placeholder="Jane" {...field} />
									</FormControl>
									<FormMessage />
								</FormItem>
							)}
						/>
						<FormField
							control={form.control}
							name="lastName"
							render={({ field }) => (
								<FormItem>
									<FormLabel>Last name</FormLabel>
									<FormControl>
										<Input placeholder="Doe" {...field} />
									</FormControl>
									<FormMessage />
								</FormItem>
							)}
						/>
					</div>
					<FormField
						control={form.control}
						name="email"
						render={({ field }) => (
							<FormItem>
								<FormLabel>Email</FormLabel>
								<FormControl>
									<Input placeholder="you@example.com" {...field} />
								</FormControl>
								<FormMessage />
							</FormItem>
						)}
					/>
					<FormField
						control={form.control}
						name="password"
						render={({ field }) => (
							<FormItem>
								<FormLabel>Password</FormLabel>
								<FormControl>
									<Input type="password" placeholder="Password" {...field} />
								</FormControl>
								<FormMessage />
							</FormItem>
						)}
					/>
					<FormField
						control={form.control}
						name="confirmPassword"
						render={({ field }) => (
							<FormItem>
								<FormLabel>Confirm password</FormLabel>
								<FormControl>
									<Input type="password" placeholder="Password" {...field} />
								</FormControl>
								<FormMessage />
							</FormItem>
						)}
					/>
					<Button
						type="submit"
						isLoading={form.formState.isSubmitting}
						className="w-full"
					>
						{isCloud ? "Create account" : "Create admin account"}
					</Button>
				</form>
			</Form>
			{!isCloud && (
				<div className="flex flex-col gap-3">
					<div className="flex items-center gap-3">
						<Separator className="flex-1" />
						<span className="shrink-0 text-xs text-muted-foreground">
							or bring back an old server
						</span>
						<Separator className="flex-1" />
					</div>
					<Button variant="outline" className="w-full" asChild>
						<Link to="/restore">Restore from a backup</Link>
					</Button>
				</div>
			)}
			<AuthLinks>
				{isCloud && (
					<span>
						Already have an account? <Link to="/">Sign in</Link>
					</span>
				)}
				<span>
					Need help?{" "}
					<a
						href="https://dokploy.com/contact"
						target="_blank"
						rel="noreferrer"
					>
						Contact us
					</a>
				</span>
			</AuthLinks>
		</>
	);
};
