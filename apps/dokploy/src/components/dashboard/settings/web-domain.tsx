import {
	INVALID_HOSTNAME_MESSAGE,
	VALID_HOSTNAME_REGEX,
} from "@dokploy/server/utils/hostname-validation";
import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { showCertificateConflictsHint } from "~/components/dashboard/settings/servers/actions/fix-certificate-conflicts";
import { AlertBlock } from "~/components/shared/alert-block";
import { FormActions, FormGrid, Section } from "~/components/shared/layout";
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
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

const addServerDomain = z
	.object({
		domain: z
			.string()
			.trim()
			.toLowerCase()
			// empty clears the server domain and reverts to IP-only access
			.refine((val) => val === "" || VALID_HOSTNAME_REGEX.test(val), {
				message: INVALID_HOSTNAME_MESSAGE,
			}),
		letsEncryptEmail: z.string().trim(),
		https: z.boolean().optional(),
		certificateType: z.enum(["letsencrypt", "none", "custom"]),
	})
	.superRefine((data, ctx) => {
		if (data.domain && data.https && !data.certificateType) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["certificateType"],
				message: "Required",
			});
		}
		if (
			data.domain &&
			data.https &&
			data.certificateType === "letsencrypt" &&
			!data.letsEncryptEmail
		) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"LetsEncrypt email is required when certificate type is letsencrypt",
				path: ["letsEncryptEmail"],
			});
		}
	});

type AddServerDomain = z.infer<typeof addServerDomain>;

export const WebDomain = () => {
	const { data, refetch } = api.settings.getWebServerSettings.useQuery();
	const { mutateAsync, isPending } =
		api.settings.assignDomainServer.useMutation();

	const form = useForm<AddServerDomain>({
		defaultValues: {
			domain: "",
			certificateType: "none",
			letsEncryptEmail: "",
			https: false,
		},
		resolver: zodResolver(addServerDomain),
	});
	const https = form.watch("https");
	const domain = form.watch("domain") || "";
	const host = data?.host || "";
	const hasChanged = domain !== host;
	useEffect(() => {
		if (data) {
			form.reset({
				domain: data?.host || "",
				certificateType: data?.certificateType || "none",
				letsEncryptEmail: data?.letsEncryptEmail || "",
				https: data?.https || false,
			});
		}
	}, [form, form.reset, data]);

	const onSubmit = async (data: AddServerDomain) => {
		await mutateAsync({
			host: data.domain,
			letsEncryptEmail: data.letsEncryptEmail,
			certificateType: data.certificateType,
			https: data.https,
		})
			.then(async (result) => {
				await refetch();
				toast.success("Domain assigned");
				if (typeof result === "object") {
					showCertificateConflictsHint(result.certificateConflicts);
				}
			})
			.catch(() => {
				toast.error("Error assigning the domain");
			});
	};

	return (
		<Section
			title="Server domain"
			description="The domain Dokploy itself is served on. Leave it empty to reach Dokploy by IP."
		>
			{hasChanged && (
				<AlertBlock type="warning" className="max-w-[960px]">
					Changing the server URL breaks auto-deploys and preview deployments
					from GitHub until you update the URLs in your GitHub apps.
				</AlertBlock>
			)}
			<Form {...form}>
				<form
					onSubmit={form.handleSubmit(onSubmit)}
					className="flex flex-col gap-4"
				>
					<FormGrid>
						<FormField
							control={form.control}
							name="domain"
							render={({ field }) => {
								return (
									<FormItem>
										<FormLabel>Domain</FormLabel>
										<FormControl>
											<Input
												className="w-full"
												placeholder={"dokploy.com"}
												{...field}
											/>
										</FormControl>
										<FormMessage />
									</FormItem>
								);
							}}
						/>

						<FormField
							control={form.control}
							name="letsEncryptEmail"
							render={({ field }) => {
								return (
									<FormItem>
										<FormLabel>Let's Encrypt email</FormLabel>
										<FormControl>
											<Input
												className="w-full"
												placeholder={"admin@example.com"}
												{...field}
											/>
										</FormControl>
										<FormMessage />
									</FormItem>
								);
							}}
						/>
					</FormGrid>
					<FormField
						control={form.control}
						name="https"
						render={({ field }) => (
							<FormItem className="flex max-w-3xl flex-row items-start justify-between gap-6 space-y-0 py-1">
								<div className="flex min-w-0 flex-col gap-0.5">
									<FormLabel>HTTPS</FormLabel>
									<FormDescription>
										Provision a TLS certificate for this domain automatically.
									</FormDescription>
									<FormMessage />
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
					{https && (
						<FormGrid>
							<FormField
								control={form.control}
								name="certificateType"
								render={({ field }) => {
									return (
										<FormItem>
											<FormLabel>Certificate provider</FormLabel>
											<Select
												onValueChange={field.onChange}
												value={field.value}
											>
												<FormControl>
													<SelectTrigger>
														<SelectValue placeholder="Select a certificate" />
													</SelectTrigger>
												</FormControl>
												<SelectContent>
													<SelectItem value={"none"}>None</SelectItem>
													<SelectItem value={"letsencrypt"}>
														Let's Encrypt
													</SelectItem>
												</SelectContent>
											</Select>
											<FormMessage />
										</FormItem>
									);
								}}
							/>
						</FormGrid>
					)}

					<FormActions className="pt-0">
						<Button isLoading={isPending} type="submit">
							Save
						</Button>
					</FormActions>
				</form>
			</Form>
		</Section>
	);
};
