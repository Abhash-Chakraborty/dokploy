import { Copy, HelpCircle, Server } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { Skeleton } from "~/components/ui/skeleton";
import { api } from "~/utils/api";

interface Props {
	domain: {
		host: string;
		https: boolean;
		path?: string;
	};
	/** The service the domain belongs to; its server decides the address. */
	id: string;
	type: "application" | "compose";
}

const RecordRow = ({
	type,
	name,
	value,
}: {
	type: "A" | "AAAA";
	name: string;
	value: string;
}) => (
	<div className="flex items-center justify-between gap-2 bg-muted p-3 rounded-md">
		<div>
			<p className="text-sm font-medium">Type: {type}</p>
			<p className="text-sm">Name: {name}</p>
			<p className="text-sm">Value: {value}</p>
		</div>
		<Button
			variant="ghost"
			size="icon"
			aria-label={`Copy ${value}`}
			onClick={() => {
				navigator.clipboard.writeText(value);
				toast.success("Copied to clipboard!");
			}}
		>
			<Copy className="size-4" />
		</Button>
	</div>
);

export const DnsHelperModal = ({ domain, id, type }: Props) => {
	const [open, setOpen] = useState(false);
	// The server's public address, never its registered one: a server joined
	// over a mesh is registered with a private IP the internet can't reach.
	const { data: target, isPending } = api.dnsSetup.serviceTarget.useQuery(
		type === "application" ? { applicationId: id } : { composeId: id },
		{ enabled: open && !!id, staleTime: 60_000, retry: false },
	);
	const name = `@ or ${domain.host.split(".")[0]}`;

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button variant="ghost" size="icon" aria-label="DNS setup help">
					<HelpCircle className="size-4" />
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<Server className="size-5" />
						DNS Configuration Guide
					</DialogTitle>
					<DialogDescription>
						Follow these steps to configure your DNS records for {domain.host}
					</DialogDescription>
				</DialogHeader>

				<div className="flex flex-col gap-4">
					<AlertBlock type="info">
						To make your domain accessible, you need to configure your DNS
						records with your domain provider (e.g., Cloudflare, GoDaddy,
						NameCheap).
					</AlertBlock>

					<div className="flex flex-col gap-6">
						<div className="rounded-lg p-4 bg-muted/40">
							<h3 className="font-medium mb-2">1. Add A Record</h3>
							<div className="flex flex-col gap-3">
								<p className="text-sm text-muted-foreground">
									Create an A record that points your domain to the server's
									public IP address:
								</p>
								{isPending ? (
									<Skeleton className="h-[76px] w-full rounded-md" />
								) : target?.ipv4 ? (
									<div className="flex flex-col gap-2">
										<RecordRow type="A" name={name} value={target.ipv4} />
										{target.ipv6 && (
											<RecordRow type="AAAA" name={name} value={target.ipv6} />
										)}
									</div>
								) : (
									<AlertBlock type="warning">
										{target?.message ??
											"Public IP unknown: set it in the server's settings."}{" "}
										Don't point public DNS at a private address: visitors can't
										reach it.
									</AlertBlock>
								)}
							</div>
						</div>

						<div className="rounded-lg p-4 bg-muted/40">
							<h3 className="font-medium mb-2">2. Verify Configuration</h3>
							<div className="flex flex-col gap-3">
								<p className="text-sm text-muted-foreground">
									After configuring your DNS records:
								</p>
								<ul className="list-disc list-inside space-y-1 text-sm">
									<li>Wait for DNS propagation (usually 15-30 minutes)</li>
									<li>
										Test your domain by visiting:{" "}
										{domain.https ? "https://" : "http://"}
										{domain.host}
										{domain.path || "/"}
									</li>
									<li>Use a DNS lookup tool to verify your records</li>
								</ul>
							</div>
						</div>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
};
