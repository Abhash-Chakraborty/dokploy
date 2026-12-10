import {
	AlertCircle,
	ChevronDown,
	ChevronRight,
	Link,
	Loader2,
	Server,
	ShieldCheck,
	Trash2,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { InfoTooltip } from "~/components/shared/info-tooltip";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { HandleCertificate } from "./handle-certificate";
import {
	extractLeafCommonName,
	getCertificateChainExpirationDetails,
	getCertificateChainInfo,
	getExpirationStatus,
} from "./utils";

export const ShowCertificates = () => {
	const { mutateAsync, isPending: isRemoving } =
		api.certificates.remove.useMutation();
	const { data, isPending, refetch } = api.certificates.all.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const [expandedChains, setExpandedChains] = useState<Set<string>>(new Set());

	return (
		<PageContainer>
			<PageHeader
				title={
					<span className="flex items-center gap-2">
						Certificates
						<InfoTooltip
							variant="warning"
							content="Certificates are created in the Traefik directory and used to secure your applications. Invalid certificates can break your Traefik instance and prevent access to your apps."
						/>
					</span>
				}
				description="Your own TLS certificates, stored in the Traefik directory."
				actions={
					permissions?.certificate.create ? <HandleCertificate /> : undefined
				}
			/>

			{isPending ? (
				<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					Loading…
				</div>
			) : data?.length === 0 ? (
				<EmptyState
					icon={ShieldCheck}
					title="No certificates yet"
					description="Traefik issues Let's Encrypt certificates on its own. Add one here only to use a certificate you already have."
					action={
						permissions?.certificate.create ? <HandleCertificate /> : undefined
					}
				/>
			) : (
				<div className="flex flex-col divide-y divide-border/70 border-y border-border/70">
					{data?.map((certificate) => {
						const expiration = getExpirationStatus(certificate.certificateData);
						const chainInfo = getCertificateChainInfo(
							certificate.certificateData,
						);
						const commonName = extractLeafCommonName(
							certificate.certificateData,
						);
						const chainDetails = chainInfo.isChain
							? getCertificateChainExpirationDetails(
									certificate.certificateData,
								)
							: null;
						const isExpanded = expandedChains.has(certificate.certificateId);

						const toggleChain = () => {
							setExpandedChains((prev) => {
								const next = new Set(prev);
								if (next.has(certificate.certificateId)) {
									next.delete(certificate.certificateId);
								} else {
									next.add(certificate.certificateId);
								}
								return next;
							});
						};

						return (
							<div
								key={certificate.certificateId}
								className="flex min-h-14 items-start justify-between gap-4 py-2.5"
							>
								<div className="flex min-w-0 flex-col gap-1">
									<span className="truncate text-sm font-medium">
										{certificate.name}
									</span>
									<span className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted-foreground">
										{commonName && <span>CN: {commonName}</span>}
										{commonName && <span aria-hidden>·</span>}
										<Server className="size-3" />
										{certificate.server
											? `${certificate.server.name} (${certificate.server.ipAddress})`
											: "Dokploy (local)"}
									</span>
									{chainInfo.isChain && (
										<div className="flex flex-col gap-1.5 mt-1">
											<button
												type="button"
												onClick={toggleChain}
												className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-muted/50 w-fit hover:bg-muted transition-colors"
											>
												{isExpanded ? (
													<ChevronDown className="size-3 text-muted-foreground" />
												) : (
													<ChevronRight className="size-3 text-muted-foreground" />
												)}
												<Link className="size-3 text-muted-foreground" />
												<span className="text-xs text-muted-foreground">
													Chain ({chainInfo.count} certificates)
												</span>
											</button>
											{isExpanded && (
												<div className="flex flex-col gap-3 pl-2 border-l-2 border-muted">
													{chainDetails?.map((cert) => (
														<div
															key={cert.index}
															className="flex flex-col gap-1 p-2 rounded-md bg-muted/30"
														>
															<span className="text-xs font-medium text-muted-foreground">
																{cert.label}
															</span>
															{cert.commonName && (
																<span className="text-xs text-muted-foreground/80">
																	CN: {cert.commonName}
																</span>
															)}
															<span className={`text-xs ${cert.className}`}>
																{cert.message}
															</span>
														</div>
													))}
												</div>
											)}
										</div>
									)}
									<div
										className={`flex items-center gap-1.5 text-[13px] ${expiration.className}`}
									>
										{expiration.status !== "valid" && (
											<AlertCircle className="size-3" />
										)}
										{expiration.message}
										{certificate.autoRenew && expiration.status !== "valid" && (
											<span className="ml-1 text-muted-foreground">
												(auto-renewal on)
											</span>
										)}
									</div>
								</div>

								<div className="flex shrink-0 items-center gap-1">
									{permissions?.certificate.update && (
										<HandleCertificate
											certificateId={certificate.certificateId}
										/>
									)}
									{permissions?.certificate.delete && (
										<DialogAction
											title="Delete certificate"
											description="Are you sure you want to delete this certificate?"
											type="destructive"
											onClick={async () => {
												await mutateAsync({
													certificateId: certificate.certificateId,
												})
													.then(() => {
														toast.success("Certificate deleted");
														refetch();
													})
													.catch(() => {
														toast.error("Error deleting certificate");
													});
											}}
										>
											<Button
												aria-label="Delete"
												variant="ghost"
												size="icon"
												className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
												isLoading={isRemoving}
											>
												<Trash2 className="size-4" />
											</Button>
										</DialogAction>
									)}
								</div>
							</div>
						);
					})}
				</div>
			)}
		</PageContainer>
	);
};
