import { cloudflareTokenUrl } from "@dokploy/server/services/abhash/dns/shared";
import { CheckCircle2, ExternalLink, KeyRound } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CloudflareIcon } from "~/components/icons/dns-provider-icons";
import { AlertBlock } from "~/components/shared/alert-block";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";

const Step = ({
	n,
	title,
	done,
	children,
}: {
	n: number;
	title: string;
	done?: boolean;
	children: React.ReactNode;
}) => (
	<li className="flex items-start gap-3">
		<span
			className={cn(
				"grid size-6 shrink-0 place-items-center rounded-full font-mono text-xs tabular-nums transition-colors duration-150",
				done
					? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
					: "bg-muted text-foreground",
			)}
		>
			{done ? <CheckCircle2 className="t-check size-3.5" /> : n}
		</span>
		<div className="flex min-w-0 flex-1 flex-col gap-2">
			<p className="text-sm leading-6 font-medium">{title}</p>
			{children}
		</div>
	</li>
);

/**
 * Three steps: open Cloudflare's token form with the permissions picked,
 * paste the token back, see the zones it reaches and connect.
 */
export const ConnectCloudflare = ({ onDone }: { onDone?: () => void }) => {
	const utils = api.useUtils();
	const [token, setToken] = useState("");
	const [opened, setOpened] = useState(false);
	const check = api.dnsSetup.checkCloudflareToken.useMutation();
	const connect = api.dnsSetup.connectCloudflare.useMutation({
		onSuccess: async (result) => {
			toast.success(`Connected ${result.provider.name}`, {
				description: `${result.zoneCount} ${result.zoneCount === 1 ? "zone" : "zones"} ready for new domains`,
			});
			setToken("");
			check.reset();
			await Promise.all([
				utils.dnsProvider.all.invalidate(),
				utils.dnsSetup.invalidate(),
			]);
			onDone?.();
		},
		onError: (error) => toast.error(error.message),
	});

	const runCheck = (value: string) => {
		if (value.trim()) check.mutate({ apiToken: value.trim() });
	};
	const result = check.data;
	const checkedToken = check.variables?.apiToken;
	const verified = !!result && checkedToken === token.trim();
	const shown = result?.zones.slice(0, 8) ?? [];

	return (
		<ol className="flex flex-col gap-5">
			<Step n={1} title="Create a token in Cloudflare" done={opened}>
				<p className="text-[13px] leading-5 text-muted-foreground">
					Zone read and DNS edit are already picked. Choose which zones it may
					change, then create it.
				</p>
				<div>
					<Button variant="outline" asChild onClick={() => setOpened(true)}>
						<a
							href={cloudflareTokenUrl()}
							target="_blank"
							rel="noopener noreferrer"
						>
							<CloudflareIcon className="size-4 text-orange-500" />
							Create token in Cloudflare
							<ExternalLink className="size-3.5 text-muted-foreground" />
						</a>
					</Button>
				</div>
			</Step>
			<Step n={2} title="Paste it here" done={verified}>
				<form
					className="flex flex-col gap-2 sm:flex-row"
					onSubmit={(event) => {
						event.preventDefault();
						runCheck(token);
					}}
				>
					<div className="relative min-w-0 flex-1">
						<KeyRound className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
						<Input
							type="password"
							autoComplete="off"
							spellCheck={false}
							aria-label="Cloudflare API token"
							placeholder="Cloudflare API token"
							className="pl-8 font-mono"
							value={token}
							onChange={(event) => setToken(event.target.value)}
							onPaste={(event) => {
								const pasted = event.clipboardData.getData("text").trim();
								if (pasted) runCheck(pasted);
							}}
						/>
					</div>
					<Button
						type="submit"
						variant="secondary"
						disabled={!token.trim()}
						isLoading={check.isPending}
					>
						Check token
					</Button>
				</form>
				{check.isError && checkedToken === token.trim() && (
					<AlertBlock type="error">{check.error.message}</AlertBlock>
				)}
			</Step>
			<Step n={3} title="Connect">
				{verified && result ? (
					<div className="t-tab-enter flex flex-col gap-3">
						{result.zoneCount === 0 ? (
							<AlertBlock type="warning">
								The token works but reaches no zones. Edit it in Cloudflare and
								add your zones under Zone resources.
							</AlertBlock>
						) : (
							<>
								<p className="text-[13px] leading-5 text-muted-foreground">
									The token reaches{" "}
									<span className="font-medium text-foreground tabular-nums">
										{result.zoneCount}{" "}
										{result.zoneCount === 1 ? "zone" : "zones"}
									</span>
									{result.accounts.length > 0 &&
										` in ${result.accounts.map((a) => a.name).join(", ")}`}
									.
								</p>
								<div className="flex flex-wrap gap-1.5">
									{shown.map((zone) => (
										<Badge key={zone} variant="blank">
											{zone}
										</Badge>
									))}
									{result.zoneCount > shown.length && (
										<Badge variant="blank">
											+{result.zoneCount - shown.length} more
										</Badge>
									)}
								</div>
							</>
						)}
						<div>
							<Button
								disabled={result.zoneCount === 0}
								isLoading={connect.isPending}
								onClick={() => connect.mutate({ apiToken: token.trim() })}
							>
								<CloudflareIcon className="size-4" />
								Connect Cloudflare
							</Button>
						</div>
					</div>
				) : (
					<p className="text-[13px] leading-5 text-muted-foreground">
						Once the token checks out, Dokploy lists the zones it reaches. New
						domains in those zones get their record in one click.
					</p>
				)}
			</Step>
		</ol>
	);
};
