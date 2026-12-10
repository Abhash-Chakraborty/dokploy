import { File, FilePlus2, Loader2, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { Switch } from "~/components/ui/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { api } from "~/utils/api";
import { EditPatchDialog } from "./edit-patch-dialog";
import { PatchEditor } from "./patch-editor";

interface Props {
	id: string;
	type: "application" | "compose";
}

export const ShowPatches = ({ id, type }: Props) => {
	const [selectedFile, setSelectedFile] = useState<string | null>(null);
	const [repoPath, setRepoPath] = useState<string | null>(null);
	const [isLoadingRepo, setIsLoadingRepo] = useState(false);

	const utils = api.useUtils();

	const { data: patches, isPending: isPatchesLoading } =
		api.patch.byEntityId.useQuery({ id, type }, { enabled: !!id });

	const mutationMap = {
		application: () => api.patch.delete.useMutation(),
		compose: () => api.patch.delete.useMutation(),
	};

	const ensureRepo = api.patch.ensureRepo.useMutation();

	const togglePatch = api.patch.toggleEnabled.useMutation();

	const { mutateAsync } = mutationMap[type]
		? mutationMap[type]()
		: api.patch.delete.useMutation();

	const handleCloseEditor = () => {
		setSelectedFile(null);
		setRepoPath(null);
	};

	if (repoPath) {
		return (
			<PatchEditor
				id={id}
				type={type}
				repoPath={repoPath || ""}
				onClose={handleCloseEditor}
			/>
		);
	}

	const handleOpenEditor = async () => {
		setIsLoadingRepo(true);
		await ensureRepo
			.mutateAsync({ id, type })
			.then((result) => {
				setRepoPath(result);
			})
			.catch((err) => {
				toast.error(err.message);
			})
			.finally(() => {
				setIsLoadingRepo(false);
			});
	};

	return (
		<Card>
			<CardHeader>
				<CardTitle>Patches</CardTitle>
				<CardDescription>
					File changes applied to the repository after it is cloned and before
					it builds.
				</CardDescription>
				<CardAction>
					{patches && patches?.length > 0 && (
						<Button onClick={handleOpenEditor} disabled={isLoadingRepo}>
							{isLoadingRepo ? (
								<Loader2 className="h-4 w-4 animate-spin" />
							) : (
								<FilePlus2 className="h-4 w-4" />
							)}
							Create patch
						</Button>
					)}
				</CardAction>
			</CardHeader>
			<CardContent>
				{isPatchesLoading ? (
					<div className="flex items-center gap-2 text-[13px] text-muted-foreground">
						<Loader2 className="size-4 animate-spin" />
						Loading patches...
					</div>
				) : patches?.length === 0 ? (
					<EmptyState
						icon={FilePlus2}
						title="No patches yet"
						description="Change configs, env files or code in the repository before each build."
						action={
							<Button
								size="sm"
								onClick={handleOpenEditor}
								disabled={isLoadingRepo}
							>
								{isLoadingRepo ? (
									<Loader2 className="h-4 w-4 animate-spin" />
								) : (
									<FilePlus2 className="h-4 w-4" />
								)}
								Create patch
							</Button>
						}
					/>
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>File path</TableHead>
								<TableHead className="w-[80px]">Type</TableHead>
								<TableHead className="w-[100px]">Enabled</TableHead>
								<TableHead className="w-[100px]">
									<span className="sr-only">Actions</span>
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{patches?.map((patch) => (
								<TableRow key={patch.patchId}>
									<TableCell className="font-mono text-sm">
										<div className="flex items-center gap-2">
											<File className="h-4 w-4 text-muted-foreground shrink-0" />
											{patch.filePath}
										</div>
									</TableCell>
									<TableCell>
										<Badge
											variant={
												patch.type === "delete"
													? "destructive"
													: patch.type === "create"
														? "default"
														: "secondary"
											}
											className="font-normal"
										>
											{patch.type}
										</Badge>
									</TableCell>
									<TableCell>
										<Switch
											aria-label={`Enable patch ${patch.filePath}`}
											checked={patch.enabled}
											onCheckedChange={(checked) => {
												togglePatch
													.mutateAsync({
														patchId: patch.patchId,
														enabled: checked,
													})
													.then(() => {
														toast.success("Patch updated");
														utils.patch.byEntityId.invalidate({
															id,
															type,
														});
													})
													.catch((err) => {
														toast.error(err.message);
													})
													.finally(() => {
														setIsLoadingRepo(false);
													});
											}}
										/>
									</TableCell>
									<TableCell>
										<div className="flex items-center gap-1">
											{(patch.type === "update" || patch.type === "create") && (
												<EditPatchDialog
													patchId={patch.patchId}
													entityId={id}
													type={type}
												/>
											)}
											<Button
												variant="ghost"
												size="icon"
												onClick={() => {
													mutateAsync({ patchId: patch.patchId })
														.then(() => {
															toast.success("Patch deleted");
															utils.patch.byEntityId.invalidate({
																id,
																type,
															});
														})
														.catch((err) => {
															toast.error(err.message);
														});
												}}
												title="Delete patch"
												aria-label="Delete patch"
												className="hover:text-destructive"
											>
												<Trash2 className="h-4 w-4" />
											</Button>
										</div>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</CardContent>
		</Card>
	);
};
