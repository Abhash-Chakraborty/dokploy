import {
	ipFamily,
	isPublicAddress,
} from "@dokploy/server/services/abhash/dns/public-address";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { api } from "~/utils/api";

const sourceLabel = {
	manual: "set by hand",
	registered: "the server's address",
	detected: "detected on the server",
} as const;

/**
 * The address public DNS points at. A server joined over a mesh is
 * registered with a private IP, so this is detected on the server or set
 * here, and DNS hints never fall back to the private one.
 */
export const PublicAddressField = ({ serverId }: { serverId: string }) => {
	const utils = api.useUtils();
	const { data, isError } = api.fleet.publicAddress.useQuery(
		{ serverId },
		{ retry: false },
	);
	const [ipv4, setIpv4] = useState("");
	const [ipv6, setIpv6] = useState("");
	useEffect(() => {
		setIpv4(data?.manual?.ipv4 ?? "");
		setIpv6(data?.manual?.ipv6 ?? "");
	}, [data?.manual?.ipv4, data?.manual?.ipv6]);

	const done = async () => {
		await utils.fleet.publicAddress.invalidate({ serverId });
		await utils.dnsSetup.invalidate();
	};
	const save = api.fleet.setPublicAddress.useMutation({
		onSuccess: async () => {
			await done();
			toast.success(
				ipv4 || ipv6
					? "Public address saved"
					: "Public address back to automatic",
			);
		},
		onError: (error) => toast.error(error.message),
	});
	const detect = api.fleet.detectPublicAddress.useMutation({
		onSuccess: async (result) => {
			await done();
			toast.success(
				result.detected?.ipv4 || result.detected?.ipv6
					? `Found ${[result.detected.ipv4, result.detected.ipv6].filter(Boolean).join(" and ")}`
					: "The server didn't report a public address",
			);
		},
		onError: (error) => toast.error(error.message),
	});

	const bad = (value: string, family: 4 | 6) =>
		!!value.trim() &&
		(ipFamily(value.trim()) !== family || !isPublicAddress(value.trim()));
	const badIpv4 = bad(ipv4, 4);
	const badIpv6 = bad(ipv6, 6);
	const changed =
		ipv4.trim() !== (data?.manual?.ipv4 ?? "") ||
		ipv6.trim() !== (data?.manual?.ipv6 ?? "");
	const detected = [data?.detected?.ipv4, data?.detected?.ipv6].filter(Boolean);

	// Only admins may read or change it.
	if (isError) return null;

	return (
		<div className="flex flex-col gap-2 py-3 border-b border-border/60 last:border-b-0">
			<div className="space-y-0.5">
				<Label>Public address for DNS</Label>
				<p className="text-[0.8rem] text-muted-foreground">
					{data?.ipv4
						? `Domains on this server point at ${data.ipv4}${data.source ? ` (${sourceLabel[data.source]})` : ""}.`
						: "Public IP unknown. DNS hints and automatic records stay off until it is known."}
					{data?.privateAddress &&
						` ${data.privateAddress} is private, so public DNS never uses it.`}
				</p>
			</div>
			<div className="grid grid-cols-2 gap-4">
				<div className="flex flex-col gap-1">
					<Input
						aria-label="Public IPv4"
						placeholder={data?.detected?.ipv4 ?? "IPv4, e.g. 203.0.113.10"}
						value={ipv4}
						onChange={(event) => setIpv4(event.target.value)}
					/>
					{badIpv4 && (
						<p className="text-[0.8rem] text-destructive">
							Not a public IPv4 address.
						</p>
					)}
				</div>
				<div className="flex flex-col gap-1">
					<Input
						aria-label="Public IPv6"
						placeholder={data?.detected?.ipv6 ?? "IPv6 (optional)"}
						value={ipv6}
						onChange={(event) => setIpv6(event.target.value)}
					/>
					{badIpv6 && (
						<p className="text-[0.8rem] text-destructive">
							Not a public IPv6 address.
						</p>
					)}
				</div>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<Button
					type="button"
					size="sm"
					variant="secondary"
					disabled={!changed || badIpv4 || badIpv6}
					isLoading={save.isPending}
					onClick={() =>
						save.mutate({
							serverId,
							ipv4: ipv4.trim() || null,
							ipv6: ipv6.trim() || null,
						})
					}
				>
					Save address
				</Button>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					isLoading={detect.isPending}
					onClick={() => detect.mutate({ serverId })}
				>
					<RefreshCw className="size-3.5" />
					Detect
				</Button>
				<span className="text-[0.8rem] text-muted-foreground">
					{detected.length > 0
						? `Detected: ${detected.join(", ")}. Leave the fields empty to use it.`
						: "Leave the fields empty to detect it on the server."}
				</span>
			</div>
		</div>
	);
};
