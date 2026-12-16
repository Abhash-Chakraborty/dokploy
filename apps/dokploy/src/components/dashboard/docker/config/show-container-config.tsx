import { useContainerConfig } from "~/components/dashboard/docker/use-container-config";
import { CodeEditor } from "~/components/shared/code-editor";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { DropdownMenuItem } from "~/components/ui/dropdown-menu";

interface Props {
	containerId: string;
	serverId?: string;
	composeId?: string;
}

export const ShowContainerConfig = ({
	containerId,
	serverId,
	composeId,
}: Props) => {
	const { data } = useContainerConfig({ containerId, serverId, composeId });
	return (
		<Dialog>
			<DialogTrigger asChild>
				<DropdownMenuItem
					className="w-full cursor-pointer"
					onSelect={(e) => e.preventDefault()}
				>
					View Config
				</DropdownMenuItem>
			</DialogTrigger>
			<DialogContent className={"w-full md:w-[70vw] min-w-[70vw]"}>
				<DialogHeader>
					<DialogTitle>Container Config</DialogTitle>
					<DialogDescription>
						See in detail the config of this container
					</DialogDescription>
				</DialogHeader>
				<div className="text-wrap rounded-lg p-4 overflow-y-auto text-sm max-h-[80vh] bg-muted/40">
					<code>
						<pre className="whitespace-pre-wrap wrap-break-word">
							<CodeEditor
								language="json"
								lineWrapping
								lineNumbers={false}
								readOnly
								value={JSON.stringify(data, null, 2)}
							/>
						</pre>
					</code>
				</div>
			</DialogContent>
		</Dialog>
	);
};
