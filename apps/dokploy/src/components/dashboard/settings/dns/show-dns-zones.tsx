import { Link } from "@tanstack/react-router";
import { ArrowLeft, Globe, Loader2 } from "lucide-react";
import { AlertBlock } from "~/components/shared/alert-block";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { api } from "~/utils/api";

interface Props {
	dnsProviderId: string;
}

const RecordCount = ({
	dnsProviderId,
	zoneId,
}: {
	dnsProviderId: string;
	zoneId: string;
}) => {
	const { data, isPending, isError } = api.dnsProvider.listRecords.useQuery({
		dnsProviderId,
		zoneId,
	});

	if (isPending) {
		return <Loader2 className="animate-spin size-4 text-muted-foreground" />;
	}

	if (isError) {
		return (
			<span className="text-[13px] text-muted-foreground">
				Records unavailable
			</span>
		);
	}

	return (
		<span className="text-[13px] text-muted-foreground tabular-nums">
			{data.length === 0
				? "No records"
				: `${data.length} record${data.length === 1 ? "" : "s"}`}
		</span>
	);
};

export const ShowDnsZones = ({ dnsProviderId }: Props) => {
	const { data: provider } = api.dnsProvider.one.useQuery({ dnsProviderId });
	const { data, isPending, isError, error } =
		api.dnsProvider.listZones.useQuery({ dnsProviderId });

	return (
		<PageContainer>
			<PageHeader
				title={
					<span className="flex items-center gap-2">
						<Link
							to="/dashboard/settings/dns"
							className="text-muted-foreground hover:text-foreground"
							aria-label="Back to DNS providers"
						>
							<ArrowLeft className="size-5" />
						</Link>
						{provider?.name ?? "Domains"}
					</span>
				}
				description="Domains this provider's credentials can manage. Open one to see and edit its DNS records."
			/>
			{isError && <AlertBlock type="error">{error?.message}</AlertBlock>}
			{isPending ? (
				<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					Loading…
				</div>
			) : data?.length === 0 ? (
				<EmptyState
					icon={Globe}
					title="No domains found"
					description="These credentials can't reach any zone. Check that the token has access to at least one domain."
				/>
			) : (
				<ul className="flex flex-col divide-y divide-border/70 border-y border-border/70">
					{data?.map((zone) => (
						<li key={zone.id}>
							<Link
								to="/dashboard/settings/dns/$dnsProviderId/$zoneId"
								params={{ dnsProviderId, zoneId: zone.id }}
								className="group flex min-h-12 items-center gap-3 rounded-md py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
							>
								<span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground transition-colors duration-150 group-hover:text-foreground">
									<Globe className="size-4" />
								</span>
								<span
									className="min-w-0 flex-1 truncate text-sm font-medium group-hover:underline group-hover:underline-offset-4"
									title={zone.name}
								>
									{zone.name}
								</span>
								<span className="shrink-0 text-right">
									<RecordCount dnsProviderId={dnsProviderId} zoneId={zone.id} />
								</span>
							</Link>
						</li>
					))}
				</ul>
			)}
		</PageContainer>
	);
};
