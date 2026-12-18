import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { RotateCcw } from "lucide-react";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { CodeEditor } from "~/components/shared/code-editor";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	Bento,
	FormGrid,
	SPAN,
	Tile,
	type TileSpan,
} from "~/components/shared/layout";
import { PageHeader } from "~/components/shared/page-header";
import { useShowAfter } from "~/components/shared/skeletons";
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
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { api } from "~/utils/api";
import { BrandImages } from "./brand-images";

const optionalUrl = z
	.string()
	.trim()
	.refine(
		(value) =>
			value === "" || value.startsWith("/") || /^https?:\/\//.test(value),
		"Use an absolute http(s) URL or a path starting with /",
	);

const schema = z.object({
	appName: z.string().trim().max(60),
	appDescription: z.string().trim().max(300),
	logoUrl: optionalUrl,
	loginLogoUrl: optionalUrl,
	faviconUrl: optionalUrl,
	logoLightUrl: optionalUrl,
	loginLogoLightUrl: optionalUrl,
	faviconLightUrl: optionalUrl,
	ogImageUrl: optionalUrl,
	supportUrl: optionalUrl,
	docsUrl: optionalUrl,
	supportEmail: z.union([z.literal(""), z.string().trim().email()]),
	passwordResetGuide: z.string().trim().max(2000),
	errorPageTitle: z.string().trim().max(120),
	errorPageDescription: z.string().trim().max(500),
	footerText: z.string().trim().max(200),
	loginHeading: z.string().trim().max(80),
	loginSubheading: z.string().trim().max(200),
	loginLinkLabel: z.string().trim().max(60),
	loginLinkUrl: optionalUrl,
	customCss: z.string(),
	hideCommunityLinks: z.boolean(),
	hideLoginGradient: z.boolean(),
	dualModeBranding: z.boolean(),
});

type FormValues = z.infer<typeof schema>;
type Toggle = "hideCommunityLinks" | "hideLoginGradient" | "dualModeBranding";
type Field = Exclude<keyof FormValues, Toggle>;

const EMPTY: FormValues = {
	appName: "",
	appDescription: "",
	logoUrl: "",
	loginLogoUrl: "",
	faviconUrl: "",
	logoLightUrl: "",
	loginLogoLightUrl: "",
	faviconLightUrl: "",
	ogImageUrl: "",
	supportUrl: "",
	docsUrl: "",
	supportEmail: "",
	passwordResetGuide: "",
	errorPageTitle: "",
	errorPageDescription: "",
	footerText: "",
	loginHeading: "",
	loginSubheading: "",
	loginLinkLabel: "",
	loginLinkUrl: "",
	customCss: "",
	hideCommunityLinks: false,
	hideLoginGradient: false,
	dualModeBranding: false,
};

const TOGGLES: { name: Toggle; label: string; hint: string }[] = [
	{
		name: "hideCommunityLinks",
		label: "Hide community links",
		hint: "The GitHub, X and Discord icons, and the repository link.",
	},
	{
		name: "hideLoginGradient",
		label: "Plain sign-in backdrop",
		hint: "A flat panel instead of the colour gradient.",
	},
	{
		name: "dualModeBranding",
		label: "Separate light-mode images",
		hint: "Use the light-mode logos and favicon when the light theme is on.",
	},
];

const SECTIONS: {
	title: string;
	description: string;
	span: TileSpan;
	toggles?: Toggle[];
	fields: { name: Field; label: string; placeholder?: string; hint?: string }[];
}[] = [
	{
		title: "Identity",
		span: 4,
		description: "Name and description shown in the browser and link previews.",
		fields: [
			{ name: "appName", label: "App name", placeholder: "Dokploy" },
			{
				name: "appDescription",
				label: "Description",
				placeholder: "Deployments for the platform team",
			},
		],
	},
	{
		title: "Images",
		span: 8,
		toggles: ["dualModeBranding"],
		description:
			"Absolute URLs. Upload your own under Brand images below and paste the link.",
		fields: [
			{
				name: "logoUrl",
				label: "Sidebar logo",
				placeholder: "https://…/logo.svg",
			},
			{
				name: "loginLogoUrl",
				label: "Sign-in logo",
				placeholder: "https://…/logo-large.svg",
			},
			{
				name: "faviconUrl",
				label: "Favicon",
				placeholder: "https://…/favicon.ico",
			},
			{
				name: "ogImageUrl",
				label: "Link preview image",
				placeholder: "https://…/og.png",
				hint: "Shown when the instance URL is shared (1200×630).",
			},
			{
				name: "logoLightUrl",
				label: "Sidebar logo, light mode",
				hint: "Used only with separate light-mode images switched on.",
			},
			{ name: "loginLogoLightUrl", label: "Sign-in logo, light mode" },
			{ name: "faviconLightUrl", label: "Favicon, light mode" },
		],
	},
	{
		title: "Sign-in page",
		span: 7,
		toggles: ["hideCommunityLinks", "hideLoginGradient"],
		description:
			"Also used on the register, invitation and password reset pages.",
		fields: [
			{ name: "loginHeading", label: "Heading", placeholder: "Sign in" },
			{
				name: "loginSubheading",
				label: "Subheading",
				placeholder: "Enter your email and password to sign in",
			},
			{
				name: "loginLinkLabel",
				label: "Side panel link text",
				placeholder: "View the repository",
			},
			{
				name: "loginLinkUrl",
				label: "Side panel link URL",
				placeholder: "https://…",
				hint: "Replaces the repository link under the description.",
			},
		],
	},
	{
		title: "Help links",
		span: 5,
		description: "Where the Docs and Support entries in the user menu point.",
		fields: [
			{ name: "docsUrl", label: "Documentation URL" },
			{ name: "supportUrl", label: "Support URL" },
			{
				name: "supportEmail",
				label: "Support email",
				placeholder: "ops@example.com",
			},
			{
				name: "passwordResetGuide",
				label: "Password reset guide",
				hint: "Shown on the forgot-password page, for instances without email.",
			},
		],
	},
	{
		title: "Error page and footer",
		span: 12,
		description: "Text for the error page and the dashboard footer.",
		fields: [
			{ name: "errorPageTitle", label: "Error page title" },
			{ name: "footerText", label: "Footer text" },
			{ name: "errorPageDescription", label: "Error page description" },
		],
	},
];

const toConfig = (values: FormValues) => ({
	...(Object.fromEntries(
		Object.entries(values)
			.filter(([, value]) => typeof value === "string")
			.map(([key, value]) => [
				key,
				(value as string).trim() === "" ? null : value,
			]),
	) as { [K in Field]: string | null }),
	hideCommunityLinks: values.hideCommunityLinks,
	hideLoginGradient: values.hideLoginGradient,
	dualModeBranding: values.dualModeBranding,
});

export const WhitelabelingForm = () => {
	const utils = api.useUtils();
	const { data, isLoading } = api.whitelabeling.get.useQuery();
	const { mutateAsync: update, isPending: isSaving } =
		api.whitelabeling.update.useMutation();
	const { mutateAsync: reset, isPending: isResetting } =
		api.whitelabeling.reset.useMutation();

	const form = useForm<FormValues>({
		defaultValues: EMPTY,
		resolver: zodResolver(schema),
	});

	useEffect(() => {
		if (!data) return;
		const saved = data as Record<string, string | boolean | null | undefined>;
		form.reset(
			Object.fromEntries(
				Object.entries(EMPTY).map(([key, fallback]) => [
					key,
					typeof fallback === "boolean"
						? !!saved[key]
						: ((saved[key] as string | null | undefined) ?? ""),
				]),
			) as FormValues,
		);
	}, [data, form]);

	const onSubmit = async (values: FormValues) => {
		await update({ whitelabelingConfig: toConfig(values) })
			.then(async () => {
				await utils.whitelabeling.invalidate();
				toast.success("Branding saved");
			})
			.catch((error: Error) => toast.error(error.message));
	};

	return (
		<>
			<PageHeader
				title="Whitelabeling"
				description="Rebrand the dashboard, sign-in page and link previews."
				actions={
					<DialogAction
						title="Reset branding?"
						description="All branding fields return to the Dokploy defaults."
						type="destructive"
						onClick={async () => {
							await reset()
								.then(async () => {
									await utils.whitelabeling.invalidate();
									form.reset(EMPTY);
									toast.success("Branding reset");
								})
								.catch((error: Error) => toast.error(error.message));
						}}
					>
						<Button variant="outline" isLoading={isResetting}>
							<RotateCcw className="size-4" />
							Reset
						</Button>
					</DialogAction>
				}
			/>
			{isLoading && !data ? (
				<WhitelabelingSkeleton />
			) : (
				<Form {...form}>
					<form onSubmit={form.handleSubmit(onSubmit)}>
						<Bento>
							{SECTIONS.map((section) => (
								<Tile
									key={section.title}
									span={section.span}
									title={section.title}
									description={section.description}
								>
									<FormGrid>
										{section.fields.map((field) => {
											const long =
												field.name === "errorPageDescription" ||
												field.name === "appDescription" ||
												field.name === "passwordResetGuide";
											return (
												<FormField
													key={field.name}
													control={form.control}
													name={field.name}
													render={({ field: input }) => (
														<FormItem
															className={
																long
																	? "space-y-1.5 col-span-full"
																	: "space-y-1.5"
															}
														>
															<FormLabel>{field.label}</FormLabel>
															<FormControl>
																{long ? (
																	<Textarea
																		{...input}
																		placeholder={field.placeholder}
																		disabled={isLoading}
																	/>
																) : (
																	<Input
																		{...input}
																		placeholder={field.placeholder}
																		disabled={isLoading}
																	/>
																)}
															</FormControl>
															{field.hint && (
																<FormDescription className="text-[13px]">
																	{field.hint}
																</FormDescription>
															)}
															<FormMessage />
														</FormItem>
													)}
												/>
											);
										})}
									</FormGrid>
									{section.toggles && (
										<div className="flex flex-col divide-y divide-border/60 border-t border-border/60">
											{TOGGLES.filter((toggle) =>
												section.toggles?.includes(toggle.name),
											).map((toggle) => (
												<FormField
													key={toggle.name}
													control={form.control}
													name={toggle.name}
													render={({ field: input }) => (
														<FormItem className="flex flex-row items-start justify-between gap-6 space-y-0 py-3">
															<div className="flex min-w-0 flex-col gap-0.5">
																<FormLabel>{toggle.label}</FormLabel>
																<FormDescription className="text-[13px]">
																	{toggle.hint}
																</FormDescription>
															</div>
															<FormControl>
																<Switch
																	checked={input.value}
																	onCheckedChange={input.onChange}
																	disabled={isLoading}
																/>
															</FormControl>
														</FormItem>
													)}
												/>
											))}
										</div>
									)}
								</Tile>
							))}
							<BrandImages />
							<Tile
								span={12}
								title="Custom CSS"
								description="Injected on every page, including sign-in."
								footer={
									<Button
										type="submit"
										isLoading={isSaving}
										disabled={isLoading}
									>
										Save branding
									</Button>
								}
							>
								<FormField
									control={form.control}
									name="customCss"
									render={({ field }) => (
										<FormItem>
											<FormControl>
												<CodeEditor
													language="css"
													value={field.value}
													onChange={field.onChange}
													className="h-64 font-mono"
													placeholder=":root { --primary: 221 83% 53%; }"
												/>
											</FormControl>
											<FormMessage />
										</FormItem>
									)}
								/>
							</Tile>
						</Bento>
					</form>
				</Form>
			)}
		</>
	);
};

function WhitelabelingSkeleton() {
	const show = useShowAfter();
	if (!show) return <div aria-busy className="min-h-96" />;
	return (
		<Bento>
			<span className="sr-only" role="status">
				Loading branding
			</span>
			{SECTIONS.map((section) => (
				<div
					key={section.title}
					aria-hidden
					className={`flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 p-4 sm:p-5 ${SPAN[section.span]}`}
				>
					<Skeleton className="h-4 w-28" />
					<Skeleton className="h-3 w-56 max-w-full opacity-70" />
					<div className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-4">
						{section.fields.map((field) => (
							<div key={field.name} className="flex flex-col gap-2">
								<Skeleton className="h-3.5 w-24" />
								<Skeleton className="h-9 w-full" />
							</div>
						))}
					</div>
				</div>
			))}
		</Bento>
	);
}
