import type React from "react";
import { useEffect, useState } from "react";
import {
	DevopsGate,
	DevopsLockIcon,
} from "~/components/abhash/devops/devops-request";
import { TerminalView } from "~/components/shared/terminal-view";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { DropdownMenuItem } from "~/components/ui/dropdown-menu";
import { api } from "~/utils/api";

interface Props {
	children?: React.ReactNode;
	serverId: string;
	asButton?: boolean;
	defaultOpen?: boolean;
}

export const TerminalModal = ({
	children,
	serverId,
	asButton = false,
	defaultOpen = false,
}: Props) => {
	const [isOpen, setIsOpen] = useState(defaultOpen);

	useEffect(() => {
		if (defaultOpen) setIsOpen(true);
	}, [defaultOpen]);
	const isLocalServer = serverId === "local";

	const { data } = api.server.one.useQuery(
		{ serverId },
		{ enabled: !!serverId && !isLocalServer },
	);

	return (
		<Dialog open={isOpen} onOpenChange={setIsOpen}>
			{asButton ? (
				<DevopsGate area="shell">
					<DialogTrigger asChild>{children}</DialogTrigger>
				</DevopsGate>
			) : (
				<DevopsGate area="shell">
					<DropdownMenuItem
						className="w-full cursor-pointer space-x-3"
						onSelect={(e) => {
							e.preventDefault();
							setIsOpen(true);
						}}
					>
						{children}
						<DevopsLockIcon area="shell" />
					</DropdownMenuItem>
				</DevopsGate>
			)}
			<DialogContent
				className="sm:max-w-7xl"
				// Esc belongs to the shell (vim, less), not the dialog.
				onEscapeKeyDown={(event) => event.preventDefault()}
			>
				<DialogHeader className="flex flex-col gap-1">
					<DialogTitle>
						Terminal on{" "}
						{isLocalServer ? "this server" : (data?.name ?? serverId)}
					</DialogTitle>
					<DialogDescription>
						A shell on the server. Use the shield to switch between root and
						your own user.
					</DialogDescription>
				</DialogHeader>
				{isOpen && (
					<TerminalView
						defaultServerId={serverId}
						showSelector={false}
						heightClassName="h-[min(600px,70dvh)]"
					/>
				)}
			</DialogContent>
		</Dialog>
	);
};
