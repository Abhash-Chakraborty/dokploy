import { Loader2, Puzzle, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { CodeEditor } from "~/components/shared/code-editor";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { api } from "~/utils/api";

interface Props {
	composeId: string;
}

export const ShowConvertedCompose = ({ composeId }: Props) => {
	const [isOpen, setIsOpen] = useState(false);
	const {
		data: compose,
		error,
		isError,
		refetch,
	} = api.compose.getConvertedCompose.useQuery(
		{ composeId },
		{
			retry: false,
		},
	);

	const { mutateAsync, isPending } = api.compose.fetchSourceType.useMutation();

	useEffect(() => {
		if (isOpen) {
			mutateAsync({ composeId })
				.then(() => {
					refetch();
				})
				.catch(() => {});
		}
	}, [isOpen]);

	return (
		<Dialog open={isOpen} onOpenChange={setIsOpen}>
			<DialogTrigger asChild>
				<Button variant="outline">
					<Puzzle className="h-4 w-4" />
					Preview compose
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-6xl max-h-[85vh] flex flex-col">
				<DialogHeader>
					<DialogTitle>Converted compose file</DialogTitle>
					<DialogDescription>
						Your compose file with the domains added. It only changes once the
						service has at least one domain.
					</DialogDescription>
				</DialogHeader>
				{isError && <AlertBlock type="error">{error?.message}</AlertBlock>}

				{isPending ? (
					<div className="flex flex-row items-center justify-center min-h-100 p-4 rounded-md bg-muted/40">
						<Loader2 className="h-8 w-8 text-muted-foreground mb-2 animate-spin" />
					</div>
				) : compose?.length === 5 ? (
					<div className="p-4 rounded-md flex flex-col items-center justify-center min-h-100 bg-muted/40">
						<Puzzle className="h-8 w-8 text-muted-foreground mb-2" />
						<span className="text-muted-foreground">
							No converted compose data available.
						</span>
					</div>
				) : (
					<>
						<div className="flex flex-row gap-2 justify-end">
							<Button
								variant="secondary"
								isLoading={isPending}
								onClick={() => {
									mutateAsync({ composeId })
										.then(() => {
											refetch();
											toast.success("Fetched source type");
										})
										.catch((err) => {
											toast.error("Error fetching source type", {
												description: err.message,
											});
										});
								}}
							>
								<RefreshCw className="h-4 w-4" />
								Refresh
							</Button>
						</div>

						<div className="flex-1 min-h-0 overflow-auto rounded-md bg-muted/40">
							<CodeEditor
								value={compose || ""}
								language="yaml"
								readOnly
								height="100%"
								wrapperClassName="h-full"
							/>
						</div>
					</>
				)}
			</DialogContent>
		</Dialog>
	);
};
