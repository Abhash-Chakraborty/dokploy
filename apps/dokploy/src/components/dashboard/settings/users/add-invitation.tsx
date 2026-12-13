import {
	STRONG_PASSWORD_MESSAGE,
	STRONG_PASSWORD_REGEX,
} from "@dokploy/server/utils/password-validation";
import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import {
	defaultEndDate,
	type ExternalFields,
	ExternalFieldsForm,
	toExternalInput,
} from "~/components/abhash/access/external-dialog";
import type { InviteResultInput } from "~/components/abhash/invites/invite-result";
import { InviteResultDialog } from "~/components/abhash/invites/invite-result-dialog";
import { AlertBlock } from "~/components/shared/alert-block";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import {
	Form,
	FormControl,
	FormDescription,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "~/components/ui/form";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api } from "~/utils/api";

const addInvitation = z
	.object({
		mode: z.enum(["invitation", "credentials"]),
		email: z
			.string()
			.trim()
			.min(1, "Email is required")
			.email({ message: "Invalid email" }),
		role: z.string().min(1, "Role is required"),
		notificationId: z.string().optional(),
		accessRole: z.string().optional(),
		accessScopes: z.array(z.string()).optional(),
		password: z.string().optional(),
		confirmPassword: z.string().optional(),
	})
	.superRefine((value, ctx) => {
		if (value.mode !== "credentials") {
			if (value.accessRole && !value.accessScopes?.length) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: "Pick at least one project or environment",
					path: ["accessScopes"],
				});
			}
			return;
		}

		if (!value.password) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "Password is required",
				path: ["password"],
			});
		} else if (!STRONG_PASSWORD_REGEX.test(value.password)) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: STRONG_PASSWORD_MESSAGE,
				path: ["password"],
			});
		}

		if (!value.confirmPassword) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "Confirm password is required",
				path: ["confirmPassword"],
			});
		} else if (value.confirmPassword.length < 8) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "Password must be at least 8 characters",
				path: ["confirmPassword"],
			});
		}

		if (
			value.password &&
			value.confirmPassword &&
			value.password !== value.confirmPassword
		) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "Passwords do not match",
				path: ["confirmPassword"],
			});
		}
	});

type AddInvitation = z.infer<typeof addInvitation>;

export const AddInvitation = () => {
	const [open, setOpen] = useState(false);
	const utils = api.useUtils();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: emailProviders } =
		api.notification.getEmailProviders.useQuery();
	const { mutateAsync: inviteMember, isPending: isInviting } =
		api.organization.inviteMember.useMutation();
	const { mutateAsync: sendInvitation } = api.user.sendInvitation.useMutation();
	const { mutateAsync: createUserWithCredentials, isPending: isCreating } =
		api.user.createUserWithCredentials.useMutation();
	const { data: customRoles } = api.customRole.all.useQuery();
	const { data: activeOrganization } = api.organization.active.useQuery();
	const { data: me } = api.user.get.useQuery();
	const { data: accessStatus } = api.access.status.useQuery();
	const canGrant =
		!!accessStatus?.rbacV2 && (me?.role === "owner" || me?.role === "admin");
	const { data: bindingRoles } = api.access.roles.useQuery(undefined, {
		enabled: open && canGrant,
	});
	const { data: scopes } = api.access.scopes.useQuery(undefined, {
		enabled: open && canGrant,
	});
	const [error, setError] = useState<string | null>(null);
	const isAdmin = me?.role === "owner" || me?.role === "admin";
	const [external, setExternal] = useState<ExternalFields | null>(null);
	const [created, setCreated] = useState<{
		invitation: InviteResultInput;
		emailSent: boolean;
	} | null>(null);

	const form = useForm<AddInvitation>({
		defaultValues: {
			mode: "invitation",
			email: "",
			role: "member",
			notificationId: "",
			accessRole: "",
			accessScopes: [],
			password: "",
			confirmPassword: "",
		},
		resolver: zodResolver(addInvitation),
	});

	const mode = form.watch("mode");
	const accessRole = form.watch("accessRole");

	useEffect(() => {
		if (!open) {
			form.reset();
			setError(null);
			setExternal(null);
		}
	}, [open, form, form.reset]);

	useEffect(() => {
		if (isCloud && form.getValues("mode") === "credentials") {
			form.setValue("mode", "invitation");
		}
	}, [form, isCloud]);

	// One provider is the common case; making it the default saves a click and
	// stops an invitation being created with no mail sent by accident.
	useEffect(() => {
		if (emailProviders?.length === 1 && !form.getValues("notificationId")) {
			form.setValue("notificationId", emailProviders[0]!.notificationId);
		}
	}, [form, emailProviders]);

	useEffect(() => {
		if (
			activeOrganization?.defaultRole &&
			activeOrganization.defaultRole !== "owner" &&
			!form.formState.dirtyFields.role
		) {
			form.setValue("role", activeOrganization.defaultRole);
		}
	}, [form, activeOrganization?.defaultRole]);

	// A whole project already covers its environments.
	const toScopes = (keys: string[]) => {
		const projectOf = new Map(
			scopes?.projects.flatMap((p) =>
				p.environments.map((e) => [e.id, p.id] as const),
			) ?? [],
		);
		return keys
			.map((key) => {
				const [type, id = ""] = key.split(":");
				return { type: type as "project" | "environment", id };
			})
			.filter(
				(scope) =>
					scope.type === "project" ||
					!keys.includes(`project:${projectOf.get(scope.id)}`),
			);
	};

	const onSubmit = async (data: AddInvitation) => {
		setError(null);

		try {
			if (data.mode === "credentials") {
				await createUserWithCredentials({
					email: data.email.toLowerCase(),
					password: data.password!,
					role: data.role,
				});
				toast.success("User created with initial credentials");
				setOpen(false);
			} else {
				const access =
					canGrant && data.accessRole && data.accessScopes?.length
						? {
								role: data.accessRole,
								scopes: toScopes(data.accessScopes),
							}
						: undefined;
				const result = await inviteMember({
					email: data.email.toLowerCase(),
					role: data.role,
					access,
					external: external ? toExternalInput(external) : undefined,
				});

				let emailSent = false;
				if (!isCloud && data.notificationId) {
					await sendInvitation({
						invitationId: result!.id,
						notificationId: data.notificationId || "",
					})
						.then(() => {
							emailSent = true;
							toast.success("Invitation created and email sent");
						})
						.catch((error: any) => {
							toast.error(error.message);
						});
				} else {
					toast.success("Invitation created");
				}

				setOpen(false);
				if (result) {
					setCreated({
						invitation: {
							id: result.id,
							email: result.email,
							role: result.role ?? "member",
							expiresAt: result.expiresAt,
							access: access ?? null,
						},
						emailSent: emailSent || !!isCloud,
					});
				}
			}
		} catch (error) {
			const message =
				error instanceof Error ? error.message : "Failed to create user";
			setError(message);
			toast.error(message);
		} finally {
			await Promise.all([
				utils.organization.allInvitations.invalidate(),
				utils.user.all.invalidate(),
			]);
		}
	};

	return (
		<>
			<InviteResultDialog
				invitation={created?.invitation ?? null}
				emailSent={created?.emailSent}
				onOpenChange={(next) => {
					if (!next) setCreated(null);
				}}
			/>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogTrigger className="" asChild>
					<Button>
						<PlusIcon className="h-4 w-4" /> Add Invitation
					</Button>
				</DialogTrigger>
				<DialogContent className="sm:max-w-2xl">
					<DialogHeader>
						<DialogTitle>Add invitation</DialogTitle>
						<DialogDescription>
							{mode === "credentials"
								? "Create a user with initial credentials"
								: "Invite a new user"}
						</DialogDescription>
					</DialogHeader>
					{error && <AlertBlock type="error">{error}</AlertBlock>}

					<Form {...form}>
						<form
							id="hook-form-add-invitation"
							onSubmit={form.handleSubmit(onSubmit)}
							className="grid w-full gap-4 "
						>
							{!isCloud && (
								<FormField
									control={form.control}
									name="mode"
									render={({ field }) => {
										return (
											<FormItem>
												<FormLabel>Invite method</FormLabel>
												<Select
													onValueChange={field.onChange}
													value={field.value}
												>
													<FormControl>
														<SelectTrigger>
															<SelectValue placeholder="Select invite method" />
														</SelectTrigger>
													</FormControl>
													<SelectContent>
														<SelectItem value="invitation">
															Invitation link
														</SelectItem>
														<SelectItem value="credentials">
															Initial credentials
														</SelectItem>
													</SelectContent>
												</Select>
												<FormDescription>
													Choose between invitation link flow or direct
													credentials provisioning
												</FormDescription>
												<FormMessage />
											</FormItem>
										);
									}}
								/>
							)}

							<FormField
								control={form.control}
								name="email"
								render={({ field }) => {
									return (
										<FormItem>
											<FormLabel>Email</FormLabel>
											<FormControl>
												<Input placeholder={"email@dokploy.com"} {...field} />
											</FormControl>
											<FormDescription>
												This will be the email of the new user
											</FormDescription>
											<FormMessage />
										</FormItem>
									);
								}}
							/>

							<FormField
								control={form.control}
								name="role"
								render={({ field }) => {
									return (
										<FormItem>
											<FormLabel>Role</FormLabel>
											<Select
												onValueChange={field.onChange}
												value={field.value}
											>
												<FormControl>
													<SelectTrigger>
														<SelectValue placeholder="Select a role" />
													</SelectTrigger>
												</FormControl>
												<SelectContent>
													<SelectItem value="member">Member</SelectItem>
													<SelectItem value="admin">Admin</SelectItem>
													{customRoles?.map((role) => (
														<SelectItem key={role.role} value={role.role}>
															{role.role}
														</SelectItem>
													))}
												</SelectContent>
											</Select>
											<FormDescription>
												Select the role for the new user
											</FormDescription>
											<FormMessage />
										</FormItem>
									);
								}}
							/>

							{canGrant && mode === "invitation" && (
								<FormField
									control={form.control}
									name="accessRole"
									render={({ field }) => (
										<FormItem>
											<FormLabel>Project access</FormLabel>
											<Select
												onValueChange={(value) =>
													field.onChange(value === "none" ? "" : value)
												}
												value={field.value || "none"}
											>
												<FormControl>
													<SelectTrigger>
														<SelectValue />
													</SelectTrigger>
												</FormControl>
												<SelectContent>
													<SelectItem value="none">None for now</SelectItem>
													{bindingRoles?.map((role) => (
														<SelectItem key={role.role} value={role.role}>
															{role.label}
															{!role.builtin && " (custom)"}
														</SelectItem>
													))}
												</SelectContent>
											</Select>
											<FormDescription>
												Granted on the projects or environments below when they
												accept.
											</FormDescription>
											<FormMessage />
										</FormItem>
									)}
								/>
							)}

							{canGrant && mode === "invitation" && accessRole && (
								<FormField
									control={form.control}
									name="accessScopes"
									render={({ field }) => {
										const selected = new Set(field.value ?? []);
										const toggle = (key: string, on: boolean) => {
											const next = new Set(selected);
											if (on) next.add(key);
											else next.delete(key);
											field.onChange([...next]);
										};
										return (
											<FormItem>
												<FormLabel>Where</FormLabel>
												<div className="max-h-56 overflow-y-auto rounded-md border">
													{scopes?.projects.length ? (
														<ul className="divide-y divide-border/60">
															{scopes.projects.map((project) => {
																const projectKey = `project:${project.id}`;
																const wholeProject = selected.has(projectKey);
																return (
																	<li key={project.id} className="px-3 py-2">
																		<div className="flex items-center gap-2 text-sm">
																			<Checkbox
																				id={`invite-${projectKey}`}
																				checked={wholeProject}
																				onCheckedChange={(on) =>
																					toggle(projectKey, on === true)
																				}
																			/>
																			<Label
																				htmlFor={`invite-${projectKey}`}
																				className="truncate font-normal"
																			>
																				{project.name}
																			</Label>
																		</div>
																		{!wholeProject &&
																			project.environments.length > 1 && (
																				<div className="flex flex-wrap gap-x-4 gap-y-1 pt-1.5 pl-6">
																					{project.environments.map((env) => {
																						const envKey = `environment:${env.id}`;
																						return (
																							<div
																								key={env.id}
																								className="flex items-center gap-2"
																							>
																								<Checkbox
																									id={`invite-${envKey}`}
																									checked={selected.has(envKey)}
																									onCheckedChange={(on) =>
																										toggle(envKey, on === true)
																									}
																								/>
																								<Label
																									htmlFor={`invite-${envKey}`}
																									className="text-xs font-normal text-muted-foreground"
																								>
																									{env.name}
																								</Label>
																							</div>
																						);
																					})}
																				</div>
																			)}
																	</li>
																);
															})}
														</ul>
													) : (
														<p className="px-3 py-2 text-sm text-muted-foreground">
															No projects yet.
														</p>
													)}
												</div>
												<FormDescription>
													A project includes its environments and services. Pick
													single environments to limit it.
												</FormDescription>
												<FormMessage />
											</FormItem>
										);
									}}
								/>
							)}

							{isAdmin && mode === "invitation" && (
								<div className="flex flex-col gap-3 rounded-lg border border-border/70 p-3">
									<div className="flex items-start gap-2">
										<Checkbox
											id="invite-external"
											checked={!!external}
											onCheckedChange={(on) =>
												setExternal(
													on === true
														? {
																expiresAt: defaultEndDate(),
																sponsorUserId: me?.user.id ?? "",
																note: "",
															}
														: null,
												)
											}
										/>
										<div className="flex flex-col gap-0.5">
											<Label htmlFor="invite-external" className="font-normal">
												External member
											</Label>
											<p className="text-xs text-muted-foreground">
												Someone from outside the company. They only reach the
												access you give them here, and are suspended after the
												end date.
											</p>
										</div>
									</div>
									{external && (
										<ExternalFieldsForm
											value={external}
											onChange={setExternal}
											idPrefix="invite-external"
										/>
									)}
								</div>
							)}

							{!isCloud &&
								mode === "invitation" &&
								(emailProviders?.length ? (
									<FormField
										control={form.control}
										name="notificationId"
										render={({ field }) => {
											return (
												<FormItem>
													<FormLabel>Email provider</FormLabel>
													<Select
														onValueChange={field.onChange}
														value={field.value}
													>
														<FormControl>
															<SelectTrigger>
																<SelectValue placeholder="Select an email provider" />
															</SelectTrigger>
														</FormControl>
														<SelectContent>
															{emailProviders.map((provider) => (
																<SelectItem
																	key={provider.notificationId}
																	value={provider.notificationId}
																>
																	{provider.name}
																</SelectItem>
															))}
														</SelectContent>
													</Select>
													<FormDescription>
														The SMTP settings of this provider are used to send
														the invitation.
													</FormDescription>
													<FormMessage />
												</FormItem>
											);
										}}
									/>
								) : (
									<div className="text-sm text-muted-foreground py-10">
										No email provider is set up, so the invitation is created as
										a link for you to copy and send yourself. Add an email
										notification under{" "}
										<Link
											to="/dashboard/settings/notifications"
											className="text-primary underline underline-offset-2"
										>
											Notifications
										</Link>{" "}
										to have Dokploy send it.
									</div>
								))}

							{!isCloud && mode === "credentials" && (
								<>
									<FormField
										control={form.control}
										name="password"
										render={({ field }) => {
											return (
												<FormItem>
													<FormLabel>Password</FormLabel>
													<FormControl>
														<Input
															type="password"
															placeholder="Enter initial password"
															{...field}
														/>
													</FormControl>
													<FormDescription>
														The user can sign in with this password immediately
													</FormDescription>
													<FormMessage />
												</FormItem>
											);
										}}
									/>

									<FormField
										control={form.control}
										name="confirmPassword"
										render={({ field }) => {
											return (
												<FormItem>
													<FormLabel>Confirm password</FormLabel>
													<FormControl>
														<Input
															type="password"
															placeholder="Confirm initial password"
															{...field}
														/>
													</FormControl>
													<FormMessage />
												</FormItem>
											);
										}}
									/>
								</>
							)}

							<DialogFooter className="flex w-full flex-row">
								<Button
									isLoading={isInviting || isCreating}
									form="hook-form-add-invitation"
									type="submit"
								>
									Create
								</Button>
							</DialogFooter>
						</form>
					</Form>
				</DialogContent>
			</Dialog>
		</>
	);
};
