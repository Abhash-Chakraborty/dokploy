import { Badge } from "~/components/ui/badge";

export type SecretStatus =
	| "expired"
	| "expiring"
	| "rotation-overdue"
	| "rotation-due"
	| "ok";

const LABELS: Record<
	Exclude<SecretStatus, "ok">,
	{ text: string; variant: "red" | "yellow" }
> = {
	expired: { text: "Expired", variant: "red" },
	"rotation-overdue": { text: "Rotation overdue", variant: "red" },
	expiring: { text: "Expires soon", variant: "yellow" },
	"rotation-due": { text: "Rotate soon", variant: "yellow" },
};

export const SecretStatusBadge = ({ status }: { status: SecretStatus }) => {
	if (status === "ok") return null;
	const { text, variant } = LABELS[status];
	return <Badge variant={variant}>{text}</Badge>;
};
