import { useState } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { Textarea } from "~/components/ui/textarea";
import { api } from "~/utils/api";
import { toastDeployOutcome } from "./outcome";

interface Props {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	freezeMessage?: string;
	/** Deploy a service now, or release a held deploy. */
	target:
		| {
				kind: "service";
				serviceType: "application" | "compose";
				serviceId: string;
		  }
		| { kind: "held"; id: string };
	onDone?: () => void;
}

/** Admins can deploy through a freeze; the reason they type goes into the audit log. */
export const OverrideFreezeDialog = ({
	open,
	onOpenChange,
	title,
	freezeMessage,
	target,
	onDone,
}: Props) => {
	const [reason, setReason] = useState("");
	const override = api.deploys.overrideFreeze.useMutation();
	const release = api.deploys.heldDeployNow.useMutation();
	const pending = override.isPending || release.isPending;
	const submit = async () => {
		if (reason.trim().length < 3) return;
		try {
			const result =
				target.kind === "service"
					? await override.mutateAsync({
							serviceType: target.serviceType,
							serviceId: target.serviceId,
							reason: reason.trim(),
						})
					: await release.mutateAsync({ id: target.id, reason: reason.trim() });
			toastDeployOutcome(result, "Deploy queued");
			setReason("");
			onOpenChange(false);
			onDone?.();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not deploy");
		}
	};
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
						void submit();
					}
				}}
			>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>
						{freezeMessage ?? "This environment is in a freeze window."} The
						deploy starts now, and your reason is saved in the audit log.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-1.5">
					<label htmlFor="freeze-reason" className="text-sm font-medium">
						Reason
					</label>
					<Textarea
						id="freeze-reason"
						value={reason}
						onChange={(event) => setReason(event.target.value)}
						placeholder="Hotfix for the checkout error"
						className="resize-none"
						autoFocus
					/>
				</div>
				<DialogFooter>
					<Button variant="ghost" onClick={() => onOpenChange(false)}>
						Cancel
					</Button>
					<Button
						onClick={() => void submit()}
						isLoading={pending}
						disabled={reason.trim().length < 3}
					>
						Deploy now
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
