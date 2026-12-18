import { Copy, ImageUp, Trash2 } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Tile } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";

const ACCEPT =
	".png,.jpg,.jpeg,.webp,.gif,.ico,.svg,image/png,image/jpeg,image/webp,image/gif,image/x-icon,image/svg+xml";

const formatSize = (bytes: number) =>
	bytes < 1024
		? `${bytes} B`
		: bytes < 1024 * 1024
			? `${(bytes / 1024).toFixed(1)} KB`
			: `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const readBase64 = (file: File) =>
	new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const result = String(reader.result ?? "");
			resolve(result.slice(result.indexOf(",") + 1));
		};
		reader.onerror = () =>
			reject(reader.error ?? new Error("Could not read the file"));
		reader.readAsDataURL(file);
	});

/** Images stored by Dokploy in /etc/dokploy/brand and served at /brand/<name>. */
export const BrandImages = () => {
	const utils = api.useUtils();
	const input = useRef<HTMLInputElement>(null);
	const {
		data: assets,
		isLoading,
		error,
	} = api.whitelabeling.assets.useQuery(undefined, { retry: false });
	const { mutateAsync: upload, isPending: isUploading } =
		api.whitelabeling.uploadAsset.useMutation();
	const { mutateAsync: remove } = api.whitelabeling.deleteAsset.useMutation();

	const urlFor = (name: string) => `${window.location.origin}/brand/${name}`;

	const onFiles = async (files: FileList | null) => {
		for (const file of Array.from(files ?? [])) {
			if (file.size > 2 * 1024 * 1024) {
				toast.error(`${file.name} is larger than 2 MB`);
				continue;
			}
			await readBase64(file)
				.then((dataBase64) => upload({ fileName: file.name, dataBase64 }))
				.then(({ name }) => toast.success(`Uploaded ${name}`))
				.catch((error: Error) => toast.error(error.message));
		}
		if (input.current) input.current.value = "";
		await utils.whitelabeling.assets.invalidate();
	};

	return (
		<Tile
			span={12}
			title="Brand images"
			description="Stored by Dokploy and served from this instance at /brand/. Copy a link into any image field above, or into an organization logo."
			actions={
				<>
					<input
						ref={input}
						type="file"
						accept={ACCEPT}
						multiple
						className="hidden"
						onChange={(event) => void onFiles(event.target.files)}
					/>
					<Button
						type="button"
						variant="outline"
						size="sm"
						isLoading={isUploading}
						onClick={() => input.current?.click()}
					>
						<ImageUp className="size-4" />
						Upload
					</Button>
				</>
			}
		>
			{error ? (
				<p className="text-sm text-muted-foreground">{error.message}</p>
			) : isLoading ? (
				<p className="text-sm text-muted-foreground">Loading images…</p>
			) : !assets?.length ? (
				<p className="text-sm text-muted-foreground">
					No images yet. PNG, JPEG, WebP, GIF, ICO or SVG, up to 2 MB each.
				</p>
			) : (
				<ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-3">
					{assets.map((asset) => (
						<li
							key={asset.name}
							className="flex min-w-0 items-center gap-3 rounded-lg border border-border/60 p-2"
						>
							<img
								src={`/brand/${asset.name}?v=${encodeURIComponent(asset.updatedAt)}`}
								alt=""
								className="size-10 shrink-0 rounded-md bg-muted object-contain"
							/>
							<div className="flex min-w-0 flex-1 flex-col">
								<span className="truncate text-sm font-medium">
									{asset.name}
								</span>
								<span className="text-xs text-muted-foreground">
									{formatSize(asset.size)}
								</span>
							</div>
							<Button
								type="button"
								variant="ghost"
								size="icon"
								aria-label={`Copy the link to ${asset.name}`}
								onClick={() =>
									navigator.clipboard
										.writeText(urlFor(asset.name))
										.then(() => toast.success("Link copied"))
										.catch(() => toast.error("Could not copy the link"))
								}
							>
								<Copy className="size-4" />
							</Button>
							<DialogAction
								title={`Delete ${asset.name}?`}
								description="Pages that still link to it will show a broken image. Images in use by branding settings can't be deleted."
								type="destructive"
								onClick={async () => {
									await remove({ name: asset.name })
										.then(async () => {
											await utils.whitelabeling.assets.invalidate();
											toast.success(`Deleted ${asset.name}`);
										})
										.catch((error: Error) => toast.error(error.message));
								}}
							>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label={`Delete ${asset.name}`}
								>
									<Trash2 className="size-4" />
								</Button>
							</DialogAction>
						</li>
					))}
				</ul>
			)}
		</Tile>
	);
};
