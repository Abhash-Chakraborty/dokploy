import { lazy, Suspense, useState } from "react";
import {
	DevopsGate,
	DevopsLockIcon,
} from "~/components/abhash/devops/devops-request";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { DropdownMenuItem } from "~/components/ui/dropdown-menu";

const Terminal = lazy(() =>
	import("./docker-terminal").then((e) => ({ default: e.DockerTerminal })),
);

interface Props {
	containerId: string;
	serverId?: string;
	children?: React.ReactNode;
	serviceId?: string;
}

export const DockerTerminalModal = ({
	children,
	containerId,
	serverId,
	serviceId,
}: Props) => {
	const [mainDialogOpen, setMainDialogOpen] = useState(false);
	const [confirmDialogOpen, setConfirmDialogOpen] = useState(false);

	const handleMainDialogOpenChange = (open: boolean) => {
		if (!open) {
			setConfirmDialogOpen(true);
		} else {
			setMainDialogOpen(true);
		}
	};

	const handleConfirm = () => {
		setConfirmDialogOpen(false);
		setMainDialogOpen(false);
	};

	const handleCancel = () => {
		setConfirmDialogOpen(false);
	};
	return (
		<Dialog open={mainDialogOpen} onOpenChange={handleMainDialogOpenChange}>
			{/* A service's own containers stay open to its team; any container is DevOps-only. */}
			{serviceId ? (
				<DialogTrigger asChild>
					<DropdownMenuItem
						className="w-full cursor-pointer space-x-3"
						onSelect={(e) => e.preventDefault()}
					>
						{children}
						{!serviceId && <DevopsLockIcon area="shell" />}
					</DropdownMenuItem>
				</DialogTrigger>
			) : (
				<DevopsGate area="shell">
					<DialogTrigger asChild>
						<DropdownMenuItem
							className="w-full cursor-pointer space-x-3"
							onSelect={(e) => e.preventDefault()}
						>
							{children}
							{!serviceId && <DevopsLockIcon area="shell" />}
						</DropdownMenuItem>
					</DialogTrigger>
				</DevopsGate>
			)}
			<DialogContent
				className="sm:max-w-7xl"
				onEscapeKeyDown={(event) => event.preventDefault()}
			>
				<DialogHeader>
					<DialogTitle>Docker Terminal</DialogTitle>
					<DialogDescription>
						Easy way to access to docker container
					</DialogDescription>
				</DialogHeader>

				<Suspense>
					<Terminal
						id="terminal"
						containerId={containerId}
						serverId={serverId || ""}
						serviceId={serviceId}
					/>
				</Suspense>
				<Dialog open={confirmDialogOpen} onOpenChange={setConfirmDialogOpen}>
					<DialogContent onEscapeKeyDown={(event) => event.preventDefault()}>
						<DialogHeader>
							<DialogTitle>
								Are you sure you want to close the terminal?
							</DialogTitle>
							<DialogDescription>
								By clicking the confirm button, the terminal will be closed.
							</DialogDescription>
						</DialogHeader>
						<DialogFooter>
							<Button variant="outline" onClick={handleCancel}>
								Cancel
							</Button>
							<Button onClick={handleConfirm}>Confirm</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			</DialogContent>
		</Dialog>
	);
};
