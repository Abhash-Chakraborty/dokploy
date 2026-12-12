import { ExternalLink, PlusIcon } from "lucide-react";
import { InfoTooltip } from "~/components/shared/info-tooltip";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { JoinServer } from "./join-server";
import { AddManager } from "./manager/add-manager";
import { AddWorker } from "./workers/add-worker";

interface Props {
	serverId?: string;
}

export const AddNode = ({ serverId }: Props) => {
	return (
		<Dialog>
			<DialogTrigger asChild>
				<Button>
					<PlusIcon className="h-4 w-4" />
					Add node
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-4xl">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						Add node
						<InfoTooltip
							variant="warning"
							content="The new node must have the same CPU architecture as the nodes already in the cluster."
						/>
					</DialogTitle>
					<DialogDescription className="flex flex-col gap-2">
						Follow the steps to add a new node to your cluster, before you start
						using this feature, you need to understand how docker swarm works.{" "}
						<a
							href="https://docs.docker.com/engine/swarm/"
							target="_blank"
							className="text-primary flex flex-row gap-2 items-center"
							rel="noopener"
						>
							Docker Swarm
							<ExternalLink className="h-4 w-4" />
						</a>
						<a
							href="https://docs.docker.com/engine/swarm/how-swarm-mode-works/nodes/"
							target="_blank"
							className="text-primary flex flex-row gap-2 items-center"
							rel="noopener"
						>
							Architecture
							<ExternalLink className="h-4 w-4" />
						</a>
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-2">
					<Tabs defaultValue="server">
						<TabsList>
							<TabsTrigger value="server">Your servers</TabsTrigger>
							<TabsTrigger value="worker">Worker</TabsTrigger>
							<TabsTrigger value="manager">Manager</TabsTrigger>
						</TabsList>
						<TabsContent value="server" className="pt-4 overflow-hidden">
							<JoinServer serverId={serverId} />
						</TabsContent>
						<TabsContent value="worker" className="pt-4 overflow-hidden">
							<AddWorker serverId={serverId} />
						</TabsContent>
						<TabsContent value="manager" className="pt-4 overflow-hidden">
							<AddManager serverId={serverId} />
						</TabsContent>
					</Tabs>
				</div>
			</DialogContent>
		</Dialog>
	);
};
