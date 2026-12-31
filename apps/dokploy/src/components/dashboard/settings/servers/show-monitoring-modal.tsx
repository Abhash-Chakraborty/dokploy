import { BarChartHorizontalBigIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { AgentHostMonitoring } from "../../monitoring/history/agent-monitoring";

interface Props {
	serverId: string;
	name: string;
	children?: React.ReactNode;
}

export const ShowMonitoringModal = ({ serverId, name, children }: Props) => (
	<Dialog>
		<DialogTrigger asChild>
			{children ?? (
				<Button
					variant="outline"
					size="icon"
					className="size-9"
					aria-label={`Usage history of ${name}`}
				>
					<BarChartHorizontalBigIcon className="size-4" />
				</Button>
			)}
		</DialogTrigger>
		<DialogContent className="sm:max-w-7xl">
			<DialogHeader>
				<DialogTitle>{name}</DialogTitle>
				<DialogDescription>CPU, memory, disk and network.</DialogDescription>
			</DialogHeader>
			<AgentHostMonitoring serverId={serverId} />
		</DialogContent>
	</Dialog>
);
