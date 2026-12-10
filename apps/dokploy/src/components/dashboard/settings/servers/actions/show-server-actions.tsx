import { useState } from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { DropdownMenuItem } from "~/components/ui/dropdown-menu";
import { ShowStorageActions } from "./show-storage-actions";
import { ShowTraefikActions } from "./show-traefik-actions";
import { ToggleDockerCleanup } from "./toggle-docker-cleanup";

interface Props {
	serverId: string;
	children?: React.ReactNode;
}

export const ShowServerActions = ({ serverId, children }: Props) => {
	const [isOpen, setIsOpen] = useState(false);
	return (
		<Dialog open={isOpen} onOpenChange={setIsOpen}>
			{children ? (
				<DialogTrigger asChild>{children}</DialogTrigger>
			) : (
				<DialogTrigger asChild>
					<DropdownMenuItem
						className="w-full cursor-pointer"
						onSelect={(e) => {
							e.preventDefault();
						}}
					>
						View actions
					</DropdownMenuItem>
				</DialogTrigger>
			)}
			<DialogContent
				className="sm:max-w-xl"
				onCloseAutoFocus={(e) => e.preventDefault()}
			>
				<div className="flex flex-col gap-1">
					<DialogTitle>Web server settings</DialogTitle>
					<DialogDescription>Reload or clean the web server.</DialogDescription>
				</div>

				<div className="flex flex-col gap-2">
					<div className="flex flex-wrap gap-2">
						<ShowTraefikActions serverId={serverId} />
						<ShowStorageActions serverId={serverId} />
					</div>
					<ToggleDockerCleanup serverId={serverId} />
				</div>
			</DialogContent>
		</Dialog>
	);
};
