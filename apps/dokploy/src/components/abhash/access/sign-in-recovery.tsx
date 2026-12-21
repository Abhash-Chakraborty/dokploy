import { Copy, KeyRound, LogOut, ShieldOff, UserX } from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { DropdownMenuItem } from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { api } from "~/utils/api";

const resetUrl = (token: string) =>
	`${window.location.origin}/reset-password?token=${encodeURIComponent(token)}`;

/** Shows a one-time reset link to copy; nothing else ever shows it again. */
const ResetLinkDialog = ({
	link,
	label,
	onClose,
}: {
	link: { token: string; expiresAt: Date | string } | null;
	label: string;
	onClose: () => void;
}) => {
	const url = link ? resetUrl(link.token) : "";
	return (
		<Dialog open={!!link} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Password reset link for {label}</DialogTitle>
					<DialogDescription>
						Send it to them privately. It works once and expires in 24 hours. It
						won't be shown again.
					</DialogDescription>
				</DialogHeader>
				<div className="flex gap-2">
					<Input readOnly value={url} className="font-mono text-xs" />
					<Button
						variant="outline"
						size="icon"
						aria-label="Copy link"
						onClick={async () => {
							await navigator.clipboard.writeText(url);
							toast.success("Link copied");
						}}
					>
						<Copy className="size-4" />
					</Button>
				</div>
				<DialogFooter>
					<Button onClick={onClose}>Done</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

// Spreads the rest so a DialogTrigger (asChild) can attach its click and ref.
const Item = ({
	icon,
	title,
	hint,
	...props
}: {
	icon: ReactNode;
	title: string;
	hint: string;
} & ComponentProps<typeof DropdownMenuItem>) => (
	<DropdownMenuItem {...props} onSelect={(e) => e.preventDefault()}>
		{icon}
		<div className="flex flex-col">
			<span>{title}</span>
			<span className="text-xs text-muted-foreground">{hint}</span>
		</div>
	</DropdownMenuItem>
);

/** Reset two-factor, hand out a password reset link, or sign a member out. */
export const MemberSignInItems = ({
	memberId,
	label,
	hasAuthenticator,
	hasPasskey,
	onChanged,
}: {
	memberId: string;
	label: string;
	hasAuthenticator: boolean;
	hasPasskey: boolean;
	onChanged: () => unknown;
}) => {
	const resetTwoFactor = api.access.members.resetTwoFactor.useMutation();
	const passwordLink = api.access.members.passwordResetLink.useMutation();
	const signOut = api.access.members.signOutEverywhere.useMutation();
	const [withPasskeys, setWithPasskeys] = useState(true);
	const [signOutToo, setSignOutToo] = useState(true);
	const [link, setLink] = useState<{
		token: string;
		expiresAt: Date | string;
	} | null>(null);

	return (
		<>
			{(hasAuthenticator || hasPasskey) && (
				<DialogAction
					title={`Reset ${label}'s two-factor?`}
					description="Their authenticator app and backup codes are removed and they are signed out. If two-factor is required, they set it up again when they next sign in."
					type="destructive"
					extra={
						hasPasskey ? (
							<div className="flex items-center gap-2 text-sm">
								<Checkbox
									id={`passkeys-${memberId}`}
									checked={withPasskeys}
									onCheckedChange={(on) => setWithPasskeys(on === true)}
								/>
								<Label htmlFor={`passkeys-${memberId}`}>
									Remove their passkeys too
								</Label>
							</div>
						) : undefined
					}
					onClick={async () => {
						await resetTwoFactor
							.mutateAsync({ memberId, passkeys: withPasskeys })
							.then(async () => {
								await onChanged();
								toast.success("Two-factor reset");
							})
							.catch((error: Error) => toast.error(error.message));
					}}
				>
					<Item
						icon={<ShieldOff className="size-4" />}
						title="Reset two-factor"
						hint="For a lost authenticator app"
					/>
				</DialogAction>
			)}
			<DialogAction
				title={`Create a password reset link for ${label}?`}
				description="You get a one-time link to send them. Their current password keeps working until they use it."
				type="default"
				extra={
					<div className="flex items-center gap-2 text-sm">
						<Checkbox
							id={`signout-${memberId}`}
							checked={signOutToo}
							onCheckedChange={(on) => setSignOutToo(on === true)}
						/>
						<Label htmlFor={`signout-${memberId}`}>
							Sign them out everywhere now
						</Label>
					</div>
				}
				onClick={async () => {
					await passwordLink
						.mutateAsync({ memberId, signOut: signOutToo })
						.then((result) => setLink(result))
						.catch((error: Error) => toast.error(error.message));
				}}
			>
				<Item
					icon={<KeyRound className="size-4" />}
					title="Password reset link"
					hint="A one-time link you send them"
				/>
			</DialogAction>
			<DialogAction
				title={`Sign ${label} out everywhere?`}
				description="Every browser they're signed in on has to sign in again. Their API keys keep working."
				type="default"
				onClick={async () => {
					await signOut
						.mutateAsync({ memberId })
						.then((result) =>
							toast.success(
								result.sessions === 1
									? "Signed out of 1 session"
									: `Signed out of ${result.sessions} sessions`,
							),
						)
						.catch((error: Error) => toast.error(error.message));
				}}
			>
				<Item
					icon={<LogOut className="size-4" />}
					title="Sign out everywhere"
					hint="Ends every session they have"
				/>
			</DialogAction>
			<ResetLinkDialog
				link={link}
				label={label}
				onClose={() => setLink(null)}
			/>
		</>
	);
};

/**
 * For an invitation whose email still has an account in no organization:
 * delete it so the invite creates a fresh one, or reset how it signs in.
 */
export const LeftoverAccountActions = ({
	invitationId,
	email,
	onChanged,
}: {
	invitationId: string;
	email: string;
	onChanged: () => unknown;
}) => {
	const leftover = api.access.members.leftoverAccount.useMutation();
	const [link, setLink] = useState<{
		token: string;
		expiresAt: Date | string;
	} | null>(null);

	return (
		<>
			<DialogAction
				title={`Delete the old account for ${email}?`}
				description="It belongs to no organization. The invitation stays, and opening it creates a new account with a new password and two-factor."
				type="destructive"
				onClick={async () => {
					await leftover
						.mutateAsync({ invitationId, action: "delete" })
						.then(async () => {
							await onChanged();
							toast.success("Old account deleted");
						})
						.catch((error: Error) => toast.error(error.message));
				}}
			>
				<Item
					icon={<UserX className="size-4" />}
					title="Delete old account"
					hint="The invite then creates a new one"
				/>
			</DialogAction>
			<DialogAction
				title={`Reset sign-in for ${email}?`}
				description="Their two-factor and passkeys are removed, and you get a one-time password reset link to send them with the invitation."
				type="default"
				onClick={async () => {
					await leftover
						.mutateAsync({ invitationId, action: "reset" })
						.then(async (result) => {
							await onChanged();
							if (!result.deleted) setLink(result);
						})
						.catch((error: Error) => toast.error(error.message));
				}}
			>
				<Item
					icon={<KeyRound className="size-4" />}
					title="Reset old account's sign-in"
					hint="Keeps the account, new password"
				/>
			</DialogAction>
			<ResetLinkDialog
				link={link}
				label={email}
				onClose={() => setLink(null)}
			/>
		</>
	);
};
