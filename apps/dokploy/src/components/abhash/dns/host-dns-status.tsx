import {
	cloudflareDnsUrl,
	normalizeHost,
} from "@dokploy/server/services/abhash/dns/shared";
import { VALID_HOSTNAME_REGEX } from "@dokploy/server/utils/hostname-validation";
import { Link } from "@tanstack/react-router";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { CloudflareIcon } from "~/components/icons/dns-provider-icons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { useDebounce } from "~/utils/hooks/use-debounce";

export type HostDnsStatus = NonNullable<
	RouterOutputs["dnsSetup"]["hostStatus"]
>;

export type DnsRecordChoice = {
	create: boolean;
	proxied: boolean | null;
	overwrite: boolean;
};

export const DEFAULT_DNS_CHOICE: DnsRecordChoice = {
	create: true,
	proxied: null,
	overwrite: false,
};

const lookupable = (host: string) =>
	VALID_HOSTNAME_REGEX.test(host) &&
	host.includes(".") &&
	!host.includes("*") &&
	!host.endsWith("sslip.io") &&
	!host.endsWith("traefik.me");

/** Looks the host up once typing pauses; `status` is only set for the host as typed now. */
export const useHostDnsStatus = ({
	host,
	enabled,
	applicationId,
	composeId,
	serverId,
}: {
	host: string;
	enabled: boolean;
	applicationId?: string;
	composeId?: string;
	serverId?: string | null;
}) => {
	const typed = normalizeHost(host);
	const settled = useDebounce(typed, 400);
	const query = api.dnsSetup.hostStatus.useQuery(
		{ host: settled, applicationId, composeId, serverId },
		{
			enabled: enabled && lookupable(settled),
			staleTime: 30_000,
			retry: false,
		},
	);
	const current = settled === typed && lookupable(typed);
	const status = current ? (query.data ?? null) : null;
	const [choice, setChoice] = useState({
		host: "",
		value: DEFAULT_DNS_CHOICE,
	});
	// An overwrite confirmed for one host must not carry over to the next.
	const value = choice.host === typed ? choice.value : DEFAULT_DNS_CHOICE;
	return {
		status,
		checking: enabled && lookupable(typed) && (!current || query.isFetching),
		choice: value,
		setChoice: (next: DnsRecordChoice) =>
			setChoice({ host: typed, value: next }),
		request: dnsRecordRequest(status, value),
	};
};

/**
 * What the domain form should ask the server to do with the record, or false
 * for nothing.
 */
export const dnsRecordRequest = (
	status: HostDnsStatus | null,
	choice: DnsRecordChoice,
): false | { proxied?: boolean; overwrite?: boolean } => {
	if (!status?.zone || !status.access.create || status.targetIssue) {
		return false;
	}
	const state = status.record?.state;
	const proxied = choice.proxied ?? undefined;
	if (state === "wildcard") return false;
	if (state === "matches") {
		const changesProxy =
			choice.proxied !== null && choice.proxied !== status.record?.proxied;
		return changesProxy && status.access.update
			? { proxied, overwrite: true }
			: false;
	}
	if (state === "elsewhere") {
		return choice.overwrite && status.access.update
			? { proxied, overwrite: true }
			: false;
	}
	return choice.create ? { proxied } : false;
};

const CopyValue = ({ label, value }: { label: string; value: string }) => {
	const [copied, setCopied] = useState(false);
	return (
		<button
			type="button"
			onClick={() => {
				navigator.clipboard.writeText(value);
				setCopied(true);
				toast.success(`Copied ${label.toLowerCase()}`);
				setTimeout(() => setCopied(false), 1200);
			}}
			className="group/copy inline-flex min-w-0 items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-left transition-colors duration-100 hover:border-border hover:bg-muted motion-safe:active:scale-[0.97]"
			aria-label={`Copy ${label.toLowerCase()} ${value}`}
		>
			<span className="text-[11px] text-muted-foreground">{label}</span>
			<span className="truncate font-mono text-xs">{value || "-"}</span>
			{copied ? (
				<Check className="t-check size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
			) : (
				<Copy className="size-3 shrink-0 text-muted-foreground group-hover/copy:text-foreground" />
			)}
		</button>
	);
};

export const ManualRecord = ({
	status,
	dashboardUrl,
}: {
	status: HostDnsStatus;
	dashboardUrl: string | null;
}) => (
	<div className="flex flex-wrap items-center gap-1.5">
		<CopyValue label="Type" value={status.copy.type} />
		<CopyValue label="Name" value={status.copy.name} />
		<CopyValue label="Value" value={status.copy.value} />
		{dashboardUrl && (
			<Button variant="ghost" size="xs" asChild>
				<a href={dashboardUrl} target="_blank" rel="noopener noreferrer">
					<CloudflareIcon className="size-3.5 text-orange-500" />
					Open in Cloudflare
					<ExternalLink className="size-3" />
				</a>
			</Button>
		)}
	</div>
);

export const recordWhere = (status: HostDnsStatus) =>
	status.record?.current
		.map((record) =>
			record.type === "A" ? record.content : `${record.type} ${record.content}`,
		)
		.join(", ") ?? "";

const ProxiedSwitch = ({
	checked,
	disabled,
	onChange,
}: {
	checked: boolean;
	disabled?: boolean;
	onChange: (value: boolean) => void;
}) => {
	const id = useId();
	return (
		<div className="ml-auto flex shrink-0 items-center gap-1.5">
			<label htmlFor={id} className="text-xs text-muted-foreground">
				Proxied
			</label>
			<Switch
				id={id}
				size="sm"
				checked={checked}
				disabled={disabled}
				onCheckedChange={onChange}
			/>
		</div>
	);
};

/**
 * One compact block under a host field: the zone the host falls in, what its
 * record says now, and the one action that makes it right.
 */
export const HostDnsStatusRow = ({
	status,
	checking,
	choice,
	onChoiceChange,
	className,
}: {
	status: HostDnsStatus | null;
	checking: boolean;
	choice: DnsRecordChoice;
	onChoiceChange: (choice: DnsRecordChoice) => void;
	className?: string;
}) => {
	if (checking && !status) {
		return (
			<div className={cn("flex items-center gap-2 pt-1", className)}>
				<Skeleton className="h-4 w-4 rounded" />
				<Skeleton className="h-3 w-48" />
			</div>
		);
	}
	if (!status) return null;

	const shell = (children: React.ReactNode) => (
		<div
			className={cn(
				"t-tab-enter flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5 text-sm transition-opacity duration-150",
				checking && "opacity-70",
				className,
			)}
		>
			{children}
		</div>
	);

	const { zone, record, access } = status;
	const dashboardUrl =
		zone?.dashboardUrl ??
		(status.nameservers?.onCloudflare
			? cloudflareDnsUrl(null, status.nameservers.zone)
			: null);

	// Before anything that offers a value to copy: without a public address
	// there is nothing a public record may point at.
	if (status.targetIssue) {
		return shell(
			<>
				<div className="flex flex-wrap items-center gap-2">
					{record && <StateBadge status={status} />}
					<span className="text-[13px] text-muted-foreground">
						{status.targetMessage}
						{!status.viaMain &&
							" Or route this server's domains through the main server."}
					</span>
				</div>
				<PrivateRecordNote status={status} />
			</>,
		);
	}

	if (!zone) {
		const ns = status.nameservers;
		return shell(
			<>
				<div className="flex flex-wrap items-center gap-2">
					{ns?.onCloudflare ? (
						<Badge variant="orange">On Cloudflare</Badge>
					) : (
						<Badge variant="blank">Manual record</Badge>
					)}
					<span className="text-[13px] text-muted-foreground">
						{ns?.onCloudflare
							? `${ns.zone} is on Cloudflare, but not in a connected account.`
							: ns
								? `${ns.zone} isn't on Cloudflare. Add this record where its DNS is hosted.`
								: "No nameservers answer for this domain yet. Add this record where its DNS is hosted."}
					</span>
					{ns?.onCloudflare && access.connect && (
						<Link
							to="/dashboard/settings/dns"
							className="text-[13px] text-primary underline-offset-4 hover:underline"
						>
							Connect Cloudflare
						</Link>
					)}
				</div>
				<ManualRecord status={status} dashboardUrl={dashboardUrl} />
			</>,
		);
	}

	if (!access.create || !record) {
		return shell(
			<>
				<div className="flex flex-wrap items-center gap-2">
					{record && <StateBadge status={status} />}
					<span className="text-[13px] text-muted-foreground">
						{record?.state === "matches" || record?.state === "wildcard"
							? `${zone.zoneName} already sends ${status.host} here.`
							: status.recordError
								? `The records in ${zone.zoneName} couldn't be read: ${status.recordError}`
								: `Your role can't change records in ${zone.zoneName}. Add this one in its DNS dashboard.`}
					</span>
				</div>
				{record?.state !== "matches" && record?.state !== "wildcard" && (
					<ManualRecord status={status} dashboardUrl={dashboardUrl} />
				)}
			</>,
		);
	}

	const isCloudflare = zone.providerType === "cloudflare";
	const proxied = choice.proxied ?? record.proxied ?? false;
	const setProxied = (value: boolean) =>
		onChoiceChange({ ...choice, proxied: value });

	if (record.state === "wildcard") {
		return shell(
			<div className="flex flex-wrap items-center gap-2">
				<StateBadge status={status} />
				<span className="text-[13px] text-muted-foreground">
					{record.wildcard?.name} already points at {status.target}, so no
					record is needed.
				</span>
			</div>,
		);
	}

	if (record.state === "matches") {
		return shell(
			<div className="flex flex-wrap items-center gap-2">
				<StateBadge status={status} />
				<span className="text-[13px] text-muted-foreground">
					{status.host} already points at {status.target}.
				</span>
				{isCloudflare && record.proxied !== null && (
					<ProxiedSwitch
						checked={proxied}
						disabled={!access.update}
						onChange={setProxied}
					/>
				)}
			</div>,
		);
	}

	if (record.state === "elsewhere") {
		return shell(
			<>
				<div className="flex flex-wrap items-center gap-2">
					<StateBadge status={status} />
					<span className="min-w-0 text-[13px] text-muted-foreground">
						{status.host} points at{" "}
						<span className="font-mono text-foreground">
							{recordWhere(status)}
						</span>
						, not {status.target}.
					</span>
				</div>
				<PrivateRecordNote status={status} />
				{access.update ? (
					<div className="flex items-start gap-2">
						<Checkbox
							id="dns-overwrite"
							checked={choice.overwrite}
							onCheckedChange={(checked) =>
								onChoiceChange({ ...choice, overwrite: checked === true })
							}
						/>
						<div className="grid min-w-0 gap-0.5">
							<label htmlFor="dns-overwrite" className="text-sm leading-none">
								Overwrite the record in {zone.zoneName}
							</label>
							<p className="text-[0.8rem] text-muted-foreground">
								Replaces it with an A record pointing at {status.target}.
								Whatever it points at now stops getting this traffic.
							</p>
						</div>
						{isCloudflare && choice.overwrite && (
							<ProxiedSwitch checked={proxied} onChange={setProxied} />
						)}
					</div>
				) : (
					<>
						<span className="text-[13px] text-muted-foreground">
							Your role can't change existing records. Change it in the DNS
							dashboard.
						</span>
						<ManualRecord status={status} dashboardUrl={dashboardUrl} />
					</>
				)}
			</>,
		);
	}

	return shell(
		<div className="flex items-start gap-2">
			<Checkbox
				id="dns-create"
				checked={choice.create}
				onCheckedChange={(checked) =>
					onChoiceChange({ ...choice, create: checked === true })
				}
			/>
			<div className="grid min-w-0 gap-0.5">
				<label htmlFor="dns-create" className="text-sm leading-none">
					Create record in {zone.zoneName}
				</label>
				<p className="text-[0.8rem] text-muted-foreground">
					An A record pointing {status.copy.name} at {status.target}.
					{record.wildcard &&
						` It takes over from ${record.wildcard.name}, which points at ${record.wildcard.content}.`}
				</p>
			</div>
			{isCloudflare && (
				<ProxiedSwitch
					checked={proxied}
					disabled={!choice.create}
					onChange={setProxied}
				/>
			)}
		</div>,
	);
};

/** Says so when a record holds an address only a private network can reach. */
export const PrivateRecordNote = ({ status }: { status: HostDnsStatus }) => {
	const addresses = status.record?.privateAddresses ?? [];
	if (addresses.length === 0) return null;
	return (
		<span className="text-[13px] text-red-600 dark:text-red-400">
			{addresses.join(", ")} {addresses.length === 1 ? "is a" : "are"} private{" "}
			{addresses.length === 1 ? "address" : "addresses"} that the internet can't
			reach, so visitors can't open {status.host}.
		</span>
	);
};

export const StateBadge = ({ status }: { status: HostDnsStatus }) => {
	if ((status.record?.privateAddresses.length ?? 0) > 0) {
		return <Badge variant="red">Private address</Badge>;
	}
	switch (status.record?.state) {
		case "matches":
			return (
				<Badge variant="green">
					{status.record.proxied ? "Record set, proxied" : "Record set"}
				</Badge>
			);
		case "wildcard":
			return <Badge variant="green">Covered by wildcard</Badge>;
		case "elsewhere":
			return <Badge variant="yellow">Points elsewhere</Badge>;
		case "missing":
			return <Badge variant="red">No record</Badge>;
		default:
			return null;
	}
};
