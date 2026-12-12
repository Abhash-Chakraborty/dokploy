import { Link } from "@tanstack/react-router";
import copy from "copy-to-clipboard";
import {
	BellIcon,
	CheckIcon,
	ClockIcon,
	CopyIcon,
	MailIcon,
	ShieldIcon,
} from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useScopeNames } from "~/components/abhash/access/grants-editor";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Skeleton } from "~/components/ui/skeleton";
import { api } from "~/utils/api";
import { buildInviteResult, type InviteResultInput } from "./invite-result";

interface Props {
	invitation: InviteResultInput | null;
	emailSent?: boolean;
	onOpenChange: (open: boolean) => void;
}

export const InviteResultDialog = ({
	invitation,
	emailSent = false,
	onOpenChange,
}: Props) => {
	const open = !!invitation;
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: emailProviders } = api.notification.getEmailProviders.useQuery(
		undefined,
		{ enabled: open },
	);
	const { data: me } = api.user.get.useQuery();
	const hasAccess = !!invitation?.access?.scopes.length;
	const { data: scopes } = api.access.scopes.useQuery(undefined, {
		enabled:
			open && hasAccess && (me?.role === "owner" || me?.role === "admin"),
	});
	const { data: bindingRoles } = api.access.roles.useQuery(undefined, {
		enabled: open && hasAccess,
	});
	const scopeName = useScopeNames(scopes);
	const [qr, setQr] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);

	const result = useMemo(
		() =>
			invitation
				? buildInviteResult(invitation, {
						origin: typeof window === "undefined" ? "" : window.location.origin,
						isCloud: !!isCloud,
						emailProviderCount: emailProviders?.length ?? 0,
						emailSent,
						roleName: (role) =>
							bindingRoles?.find((r) => r.role === role)?.label,
						scopeName: scopes ? scopeName : undefined,
					})
				: null,
		[
			invitation,
			isCloud,
			emailProviders,
			emailSent,
			bindingRoles,
			scopes,
			scopeName,
		],
	);

	const link = result?.link;
	useEffect(() => {
		setQr(null);
		setCopied(false);
		if (!link) return;
		let cancelled = false;
		QRCode.toDataURL(link, { margin: 1, width: 384 })
			.then((url) => {
				if (!cancelled) setQr(url);
			})
			.catch(() => {
				if (!cancelled) setQr(null);
			});
		return () => {
			cancelled = true;
		};
	}, [link]);

	const copyLink = () => {
		if (!link) return;
		copy(link);
		setCopied(true);
		toast.success("Invitation link copied");
		setTimeout(() => setCopied(false), 1500);
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>Invitation link</DialogTitle>
					<DialogDescription>
						{emailSent
							? `Sent to ${result?.email}. You can also share the link yourself.`
							: `Send this link to ${result?.email}. It works once and signs them up with the access below.`}
					</DialogDescription>
				</DialogHeader>

				{result && (
					<div className="grid gap-4">
						<div className="flex items-center gap-2">
							<Input
								readOnly
								value={result.link}
								aria-label="Invitation link"
								className="font-mono text-xs"
								onFocus={(event) => event.currentTarget.select()}
							/>
							<Button type="button" variant="secondary" onClick={copyLink}>
								{copied ? (
									<CheckIcon className="size-4" />
								) : (
									<CopyIcon className="size-4" />
								)}
								Copy
							</Button>
						</div>

						<div className="grid gap-4 sm:grid-cols-[auto_1fr]">
							<div className="flex items-center justify-center rounded-lg bg-muted/40 p-3">
								{qr ? (
									<img
										src={qr}
										alt="QR code for the invitation link"
										className="size-40 rounded-md bg-white p-1"
									/>
								) : (
									<Skeleton className="size-40 rounded-md" />
								)}
							</div>
							<div className="grid content-start gap-3 text-sm">
								<div className="flex items-start gap-2">
									<ClockIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
									<div>
										<div
											className={
												result.expiry.expired ? "text-destructive" : undefined
											}
										>
											{result.expiry.label}
										</div>
										<div className="text-xs text-muted-foreground">
											{new Date(
												invitation?.expiresAt ?? Date.now(),
											).toLocaleString()}
										</div>
									</div>
								</div>
								<div className="flex items-start gap-2">
									<ShieldIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
									<div className="grid gap-1">
										<div>
											<Badge variant="secondary">{result.roleLabel}</Badge>
										</div>
										{result.access.length > 0 ? (
											<div className="grid gap-0.5 text-xs text-muted-foreground">
												{result.access.map((line) => (
													<span key={line}>{line}</span>
												))}
											</div>
										) : (
											<div className="text-xs text-muted-foreground">
												No project access yet. Grant it after they join.
											</div>
										)}
									</div>
								</div>
								{emailSent && (
									<div className="flex items-start gap-2">
										<MailIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
										<div>Email sent</div>
									</div>
								)}
							</div>
						</div>

						{result.showEmailNote && (
							<div className="flex flex-col gap-3 rounded-lg border border-dashed p-3 sm:flex-row sm:items-center sm:justify-between">
								<div className="flex items-start gap-2 text-sm">
									<MailIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
									<p className="text-muted-foreground">
										No email channel is set up, so Dokploy can't send this for
										you. Share the link or QR code yourself.
									</p>
								</div>
								<Button
									asChild
									variant="outline"
									size="sm"
									className="shrink-0"
								>
									<Link to="/dashboard/settings/notifications">
										<BellIcon className="size-4" />
										Set up email
									</Link>
								</Button>
							</div>
						)}
					</div>
				)}

				<DialogFooter>
					<Button type="button" onClick={() => onOpenChange(false)}>
						Done
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
