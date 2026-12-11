import {
	STRONG_PASSWORD_MESSAGE,
	STRONG_PASSWORD_REGEX,
} from "@dokploy/server/utils/password-validation";
import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { Palette } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { AlertBlock } from "~/components/shared/alert-block";
import {
	Bento,
	FormActions,
	FormGrid,
	SettingRow,
	Tile,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Avatar, AvatarFallback } from "~/components/ui/avatar";
import { Button } from "~/components/ui/button";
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
import { RadioGroup, RadioGroupItem } from "~/components/ui/radio-group";
import { Switch } from "~/components/ui/switch";
import { getAvatarType, isSolidColorAvatar } from "~/lib/avatar-utils";
import { generateSHA256Hash, getFallbackAvatarInitials } from "~/lib/utils";
import { api } from "~/utils/api";
import { Configure2FA } from "./configure-2fa";
import { Enable2FA } from "./enable-2fa";

const profileSchema = z.object({
	email: z
		.string()
		.trim()
		.email("Please enter a valid email address")
		.min(1, "Email is required"),
	password: z
		.string()
		.nullable()
		.refine((val) => !val || STRONG_PASSWORD_REGEX.test(val), {
			message: STRONG_PASSWORD_MESSAGE,
		}),
	currentPassword: z.string().nullable(),
	image: z.string().optional(),
	firstName: z.string().optional(),
	lastName: z.string().optional(),
	allowImpersonation: z.boolean().optional().default(false),
});

type Profile = z.infer<typeof profileSchema>;

const randomImages = [
	"/avatars/avatar-1.png",
	"/avatars/avatar-2.png",
	"/avatars/avatar-3.png",
	"/avatars/avatar-4.png",
	"/avatars/avatar-5.png",
	"/avatars/avatar-6.png",
	"/avatars/avatar-7.png",
	"/avatars/avatar-8.png",
	"/avatars/avatar-9.png",
	"/avatars/avatar-10.png",
	"/avatars/avatar-11.png",
	"/avatars/avatar-12.png",
];

export const ProfileForm = () => {
	const { data, refetch, isPending } = api.user.get.useQuery();
	const { data: isCloud } = api.settings.isCloud.useQuery();

	const {
		mutateAsync,
		isPending: isUpdating,
		isError,
		error,
	} = api.user.update.useMutation();
	const [gravatarHash, setGravatarHash] = useState<string | null>(null);
	const colorInputRef = useRef<HTMLInputElement>(null);
	const formId = useId();

	const availableAvatars = useMemo(() => {
		if (gravatarHash === null) return randomImages;
		return randomImages.concat([
			`https://www.gravatar.com/avatar/${gravatarHash}`,
		]);
	}, [gravatarHash]);

	const form = useForm({
		defaultValues: {
			email: data?.user?.email || "",
			password: "",
			image: data?.user?.image || "",
			currentPassword: "",
			allowImpersonation: data?.user?.allowImpersonation || false,
			firstName: data?.user?.firstName || "",
			lastName: data?.user?.lastName || "",
		},
		resolver: zodResolver(profileSchema),
	});

	useEffect(() => {
		if (data) {
			form.reset(
				{
					email: data?.user?.email || "",
					password: form.getValues("password") || "",
					image: data?.user?.image || "",
					currentPassword: form.getValues("currentPassword") || "",
					allowImpersonation: data?.user?.allowImpersonation,
					firstName: data?.user?.firstName || "",
					lastName: data?.user?.lastName || "",
				},
				{
					keepValues: true,
				},
			);
			form.setValue("allowImpersonation", data?.user?.allowImpersonation);

			if (data.user.email) {
				generateSHA256Hash(data.user.email).then((hash) => {
					setGravatarHash(hash);
				});
			}
		}
	}, [form, data]);

	const onSubmit = async (values: Profile) => {
		try {
			await mutateAsync({
				email: values.email.toLowerCase(),
				password: values.password || undefined,
				image: values.image,
				currentPassword: values.currentPassword || undefined,
				allowImpersonation: values.allowImpersonation,
				firstName: values.firstName || undefined,
				lastName: values.lastName || undefined,
			});
			await refetch();
			toast.success("Profile Updated");
			form.reset({
				email: values.email,
				password: "",
				image: values.image,
				currentPassword: "",
				firstName: values.firstName || "",
				lastName: values.lastName || "",
			});
		} catch (error) {
			toast.error("Error updating the profile", {
				description: error instanceof Error ? error.message : undefined,
			});
		}
	};

	return (
		<PageContainer>
			<PageHeader
				title="Profile"
				description="Your name, email, password and avatar."
			/>
			{isError && <AlertBlock type="error">{error?.message}</AlertBlock>}
			{isPending ? (
				<Bento>
					<TileSkeleton span={8} lines={5} />
					<TileSkeleton span={4} lines={3} />
				</Bento>
			) : (
				<Form {...form}>
					<Bento>
						<Tile
							span={8}
							title="Account"
							description="How you appear to the people you work with."
						>
							<form
								id={formId}
								onSubmit={form.handleSubmit(onSubmit)}
								className="flex flex-col gap-4"
							>
								<FormGrid>
									<FormField
										control={form.control}
										name="firstName"
										render={({ field }) => (
											<FormItem>
												<FormLabel>First name</FormLabel>
												<FormControl>
													<Input placeholder="John" {...field} />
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
									<FormField
										control={form.control}
										name="email"
										render={({ field }) => (
											<FormItem className="col-span-full">
												<FormLabel>Email</FormLabel>
												<FormControl>
													<Input placeholder="Email" {...field} />
												</FormControl>
												<FormMessage />
											</FormItem>
										)}
									/>
									<FormField
										control={form.control}
										name="image"
										render={({ field }) => (
											<FormItem className="col-span-full">
												<FormLabel>Avatar</FormLabel>
												<FormControl>
													<RadioGroup
														onValueChange={(e) => {
															field.onChange(e);
														}}
														defaultValue={getAvatarType(field.value)}
														value={getAvatarType(field.value)}
														className="flex flex-row flex-wrap gap-2"
													>
														<FormItem key="no-avatar">
															<FormLabel className="[&:has([data-state=checked])>.default-avatar]:border-primary [&:has([data-state=checked])>.default-avatar]:border-1 [&:has([data-state=checked])>.default-avatar]:p-px cursor-pointer">
																<FormControl>
																	<RadioGroupItem
																		value=""
																		className="sr-only"
																	/>
																</FormControl>

																<Avatar className="default-avatar h-12 w-12 rounded-full hover:p-px hover:border-primary transition-transform rounded-lg bg-muted/40">
																	<AvatarFallback className="rounded-lg">
																		{getFallbackAvatarInitials(
																			`${data?.user?.firstName} ${data?.user?.lastName}`.trim(),
																		)}
																	</AvatarFallback>
																</Avatar>
															</FormLabel>
														</FormItem>
														<FormItem key="custom-upload">
															<FormLabel className="[&:has([data-state=checked])>.upload-avatar]:border-primary [&:has([data-state=checked])>.upload-avatar]:border-1 [&:has([data-state=checked])>.upload-avatar]:p-px cursor-pointer">
																<FormControl>
																	<RadioGroupItem
																		value="upload"
																		className="sr-only"
																	/>
																</FormControl>
																<div
																	className="upload-avatar h-12 w-12 rounded-full border-muted-foreground hover:border-primary transition-colors flex items-center justify-center bg-muted/50 hover:bg-muted overflow-hidden py-10"
																	onClick={() =>
																		document
																			.getElementById("avatar-upload")
																			?.click()
																	}
																>
																	{field.value?.startsWith("data:") ? (
																		// biome-ignore lint/performance/noImgElement: this is an justified use of img element
																		<img
																			src={field.value}
																			alt="Custom avatar"
																			className="h-full w-full object-cover rounded-full"
																		/>
																	) : (
																		<svg
																			className="h-5 w-5 text-muted-foreground"
																			fill="none"
																			stroke="currentColor"
																			viewBox="0 0 24 24"
																		>
																			<path
																				strokeLinecap="round"
																				strokeLinejoin="round"
																				strokeWidth={2}
																				d="M12 4v16m8-8H4"
																			/>
																		</svg>
																	)}
																</div>
																<input
																	id="avatar-upload"
																	type="file"
																	accept="image/*"
																	className="hidden"
																	onChange={async (e) => {
																		const file = e.target.files?.[0];
																		if (file) {
																			// max file size 2mb
																			if (file.size > 2 * 1024 * 1024) {
																				toast.error(
																					"Image size must be less than 2MB",
																				);
																				return;
																			}
																			const reader = new FileReader();
																			reader.onload = (event) => {
																				const result = event.target
																					?.result as string;
																				field.onChange(result);
																			};
																			reader.readAsDataURL(file);
																		}
																	}}
																/>
															</FormLabel>
														</FormItem>
														<FormItem key="color-avatar">
															<FormLabel className="[&:has([data-state=checked])>.color-avatar]:border-primary [&:has([data-state=checked])>.color-avatar]:border-1 [&:has([data-state=checked])>.color-avatar]:p-px cursor-pointer relative">
																<FormControl>
																	<RadioGroupItem
																		value="color"
																		className="sr-only"
																	/>
																</FormControl>
																<div
																	className="color-avatar h-12 w-12 rounded-full hover:p-px hover:border-primary transition-colors flex items-center justify-center overflow-hidden cursor-pointer rounded-lg bg-muted/40"
																	style={{
																		backgroundColor: isSolidColorAvatar(
																			field.value,
																		)
																			? field.value
																			: undefined,
																	}}
																	onClick={() => colorInputRef.current?.click()}
																>
																	{!isSolidColorAvatar(field.value) && (
																		<Palette className="h-5 w-5 text-muted-foreground" />
																	)}
																</div>
																<input
																	ref={colorInputRef}
																	type="color"
																	className="absolute opacity-0 pointer-events-none w-12 h-12 top-0 left-0"
																	value={field.value}
																	onChange={field.onChange}
																/>
															</FormLabel>
														</FormItem>
														{availableAvatars.map((image) => (
															<FormItem key={image}>
																<FormLabel className="[&:has([data-state=checked])>img]:border-primary [&:has([data-state=checked])>img]:border-1 [&:has([data-state=checked])>img]:p-px cursor-pointer">
																	<FormControl>
																		<RadioGroupItem
																			value={image}
																			className="sr-only"
																		/>
																	</FormControl>

																	{/* biome-ignore lint/performance/noImgElement: this is an justified use of img element */}
																	<img
																		key={image}
																		src={image}
																		alt="avatar"
																		className="h-12 w-12 rounded-full hover:p-px hover:border-primary transition-transform rounded-lg bg-muted/40"
																	/>
																</FormLabel>
															</FormItem>
														))}
													</RadioGroup>
												</FormControl>
												<FormMessage />
											</FormItem>
										)}
									/>
									{isCloud && (
										<FormField
											control={form.control}
											name="allowImpersonation"
											render={({ field }) => (
												<FormItem className="flex flex-row items-start justify-between gap-6 space-y-0 py-1 col-span-full">
													<div className="flex min-w-0 flex-col gap-0.5">
														<FormLabel>Allow impersonation</FormLabel>
														<FormDescription>
															Let Dokploy Cloud support sign in as you for a
															short time to troubleshoot a problem.
														</FormDescription>
													</div>
													<FormControl>
														<Switch
															checked={field.value}
															onCheckedChange={field.onChange}
														/>
													</FormControl>
												</FormItem>
											)}
										/>
									)}
								</FormGrid>
							</form>
						</Tile>
						<Tile
							span={4}
							title="Password and 2FA"
							description="Fill in both password fields only to change it."
						>
							<FormField
								control={form.control}
								name="currentPassword"
								render={({ field }) => (
									<FormItem>
										<FormLabel>Current password</FormLabel>
										<FormControl>
											<Input
												type="password"
												form={formId}
												placeholder="Current password"
												{...field}
												value={field.value || ""}
											/>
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
										<FormLabel>New password</FormLabel>
										<FormControl>
											<Input
												type="password"
												form={formId}
												placeholder="New password"
												{...field}
												value={field.value || ""}
											/>
										</FormControl>
										<FormMessage />
									</FormItem>
								)}
							/>

							<SettingRow
								className="mt-auto border-t border-border/70 pt-4 pb-0"
								label="Two-factor authentication"
								description={
									data?.user.twoFactorEnabled
										? "On: sign-in asks for a code from your authenticator app."
										: "Off: add a code from an authenticator app to every sign-in."
								}
								control={
									!data?.user.twoFactorEnabled ? (
										<Enable2FA />
									) : (
										<Configure2FA />
									)
								}
							/>
						</Tile>
					</Bento>
					<FormActions className="pt-0">
						<Button type="submit" form={formId} isLoading={isUpdating}>
							Save
						</Button>
					</FormActions>
				</Form>
			)}
		</PageContainer>
	);
};
