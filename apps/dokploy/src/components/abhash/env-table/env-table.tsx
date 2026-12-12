import {
	EyeIcon,
	EyeOffIcon,
	FileUpIcon,
	KeyRoundIcon,
	Loader2,
	PlusIcon,
	SearchIcon,
	Trash2,
} from "lucide-react";
import {
	type ClipboardEvent,
	type CSSProperties,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { EmptyState } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { cn } from "~/lib/utils";
import { CopyFromEnvironment, type CopySource } from "./copy-from-environment";
import {
	type EnvPairRow,
	type EnvRow,
	isMaskedValue,
	isReferenceValue,
	looksLikeDotenv,
	mergeEnvPairs,
	parseDotenvPaste,
	parseEnvRows,
	secretKeysFor,
	serializeEnvRows,
	withSecretMarker,
} from "./env-rows";
import { useEnvReveal } from "./use-env-reveal";

export type EnvUsageService = {
	id: string;
	name: string;
	type: string;
	environmentName: string;
};

export type EnvUsage = {
	data?: Record<string, EnvUsageService[]>;
	isLoading: boolean;
};

type Props = {
	value: string;
	onChange: (text: string) => void;
	readOnly?: boolean;
	onReveal?: () => Promise<boolean>;
	isRevealing?: boolean;
	usage?: EnvUsage;
	copySource?: CopySource;
	className?: string;
};

const hidden = { WebkitTextSecurity: "disc" } as CSSProperties;

const UsedBy = ({ usage, name }: { usage: EnvUsage; name: string }) => {
	if (usage.isLoading) return <Skeleton className="h-5 w-16" />;
	const services = usage.data?.[name] ?? [];
	if (services.length === 0) {
		return <span className="text-muted-foreground text-xs">Unused</span>;
	}
	return (
		<Popover>
			<PopoverTrigger asChild>
				<Button type="button" variant="ghost" size="xs" className="-ml-2">
					Used by {services.length}
				</Button>
			</PopoverTrigger>
			<PopoverContent align="start" className="w-64 p-2">
				<p className="px-1 pb-1.5 text-muted-foreground text-xs">
					Services that reference {name}
				</p>
				<ul className="flex flex-col">
					{services.map((service) => (
						<li
							key={`${service.type}-${service.id}`}
							className="flex items-center justify-between gap-3 rounded-md px-1 py-1 text-sm"
						>
							<span className="truncate">{service.name}</span>
							<span className="shrink-0 text-muted-foreground text-xs">
								{service.environmentName}
							</span>
						</li>
					))}
				</ul>
			</PopoverContent>
		</Popover>
	);
};

export const EnvTable = ({
	value,
	onChange,
	readOnly,
	onReveal,
	isRevealing,
	usage,
	copySource,
	className,
}: Props) => {
	const [rows, setRows] = useState<EnvRow[]>(() => parseEnvRows(value));
	const emitted = useRef(value);
	const [shown, setShown] = useState<Set<string>>(new Set());
	const [query, setQuery] = useState("");
	const [newKey, setNewKey] = useState("");
	const [newValue, setNewValue] = useState("");
	const fileInput = useRef<HTMLInputElement>(null);
	const { reveal, isRevealing: isCopying } = useEnvReveal();

	useEffect(() => {
		if (value !== emitted.current) {
			emitted.current = value;
			setRows(parseEnvRows(value));
		}
	}, [value]);

	const commit = (next: EnvRow[]) => {
		setRows(next);
		const text = serializeEnvRows(next);
		emitted.current = text;
		onChange(text);
	};

	const secretKeys = useMemo(() => secretKeysFor(rows), [rows]);
	const pairs = rows.filter((row): row is EnvPairRow => row.kind === "pair");
	const needle = query.trim().toLowerCase();
	const visible = needle
		? pairs.filter((row) => row.key.toLowerCase().includes(needle))
		: pairs;

	const updateRow = (id: string, patch: Partial<EnvPairRow>) =>
		commit(
			rows.map((row) =>
				row.id === id && row.kind === "pair" ? { ...row, ...patch } : row,
			),
		);

	const removeRow = (row: EnvPairRow) => {
		const before = rows;
		commit(rows.filter((item) => item.id !== row.id));
		toast(`Removed ${row.key}`, {
			action: { label: "Undo", onClick: () => commit(before) },
		});
	};

	const toggleSecret = (key: string, secret: boolean) => {
		const next = new Set(secretKeys);
		if (secret) next.add(key);
		else next.delete(key);
		commit(withSecretMarker(rows, next));
	};

	const toggleShown = async (row: EnvPairRow) => {
		if (shown.has(row.key)) {
			setShown((prev) => {
				const next = new Set(prev);
				next.delete(row.key);
				return next;
			});
			return;
		}
		if (isMaskedValue(row.value) && onReveal && !(await onReveal())) return;
		setShown((prev) => new Set(prev).add(row.key));
	};

	const bulkAdd = (text: string, label: string) => {
		const incoming = parseDotenvPaste(text);
		if (incoming.length === 0) {
			toast.error(`No variables found in ${label}`);
			return;
		}
		const result = mergeEnvPairs(rows, incoming, "overwrite");
		commit(result.rows);
		toast.success(
			`Added ${result.added}, updated ${result.updated} from ${label}`,
		);
	};

	const addRow = () => {
		const key = newKey.trim();
		if (!key) return;
		if (!/^[\w.-]+$/.test(key)) {
			toast.error("Names can use letters, digits, _, . and -");
			return;
		}
		commit(mergeEnvPairs(rows, [{ key, value: newValue }], "overwrite").rows);
		setNewKey("");
		setNewValue("");
	};

	const onPasteKey = (event: ClipboardEvent<HTMLInputElement>) => {
		const text = event.clipboardData.getData("text");
		if (!text.includes("\n") && !/^[\w.-]+\s*=/.test(text.trim())) return;
		if (!looksLikeDotenv(text)) return;
		event.preventDefault();
		bulkAdd(text, "the pasted text");
		setNewKey("");
	};

	const importFile = async (file: File | undefined) => {
		if (!file) return;
		if (file.size > 512 * 1024) {
			toast.error("That file is too large for an .env file");
			return;
		}
		bulkAdd(await file.text(), file.name);
		if (fileInput.current) fileInput.current.value = "";
	};

	const copyFrom = async (id: string, label: string) => {
		if (!copySource) return;
		const result = await reveal(copySource.target, id);
		if (!result) return;
		const incoming = parseDotenvPaste(result.env ?? "");
		if (incoming.length === 0) {
			toast.info(`${label} has no variables`);
			return;
		}
		const merged = mergeEnvPairs(rows, incoming, "keep");
		commit(merged.rows);
		toast.success(
			merged.skipped
				? `Copied ${merged.added}. Kept ${merged.skipped} already set here`
				: `Copied ${merged.added} from ${label}`,
		);
	};

	return (
		<div
			className={cn("flex w-full min-w-0 flex-col gap-3", className)}
			data-agent-id="env:editor"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="relative w-full max-w-64">
					<SearchIcon className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-2.5 size-3.5 text-muted-foreground" />
					<Input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder="Search names"
						className="h-8 pl-8"
						aria-label="Search variables"
						data-agent-id="env:search"
					/>
				</div>
				{!readOnly && (
					<div className="flex flex-wrap items-center gap-2">
						{copySource && (
							<CopyFromEnvironment
								source={copySource}
								disabled={isCopying}
								onPick={copyFrom}
							/>
						)}
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => fileInput.current?.click()}
						>
							<FileUpIcon className="size-3.5" />
							Import .env
						</Button>
						<input
							ref={fileInput}
							type="file"
							accept=".env,.txt,text/plain"
							className="hidden"
							onChange={(event) => importFile(event.target.files?.[0])}
						/>
					</div>
				)}
			</div>

			{pairs.length === 0 ? (
				<EmptyState
					icon={KeyRoundIcon}
					title="No variables yet"
					description={
						readOnly
							? "Nothing is set here."
							: "Add a name and value below, or paste a whole .env into the name box."
					}
					hints={
						readOnly
							? undefined
							: [
									"Paste KEY=value lines to add many at once",
									"Import an .env file from your computer",
									"Mark a row secret to keep its value hidden",
								]
					}
				/>
			) : (
				<div className="overflow-hidden rounded-lg border">
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead className="w-[32%]">Name</TableHead>
								<TableHead>Value</TableHead>
								{usage && <TableHead className="w-28">Used by</TableHead>}
								<TableHead className="w-20">Secret</TableHead>
								<TableHead className="w-20 text-right">
									<span className="sr-only">Actions</span>
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{visible.length === 0 && (
								<TableRow>
									<TableCell
										colSpan={usage ? 5 : 4}
										className="py-6 text-center text-muted-foreground text-sm"
									>
										No names match “{query}”.
									</TableCell>
								</TableRow>
							)}
							{visible.map((row) => {
								const secret = secretKeys.has(row.key);
								const masked = isMaskedValue(row.value);
								const conceal =
									secret &&
									!shown.has(row.key) &&
									!masked &&
									!isReferenceValue(row.value);
								return (
									<TableRow key={row.id} className="group">
										<TableCell className="py-1.5">
											<Input
												value={row.key}
												readOnly={readOnly}
												onChange={(event) =>
													updateRow(row.id, { key: event.target.value })
												}
												className="h-8 font-mono text-[13px]"
												aria-label="Name"
											/>
										</TableCell>
										<TableCell className="py-1.5">
											<Input
												value={row.value}
												readOnly={readOnly}
												style={conceal ? hidden : undefined}
												onFocus={(event) =>
													masked && !readOnly && event.target.select()
												}
												onChange={(event) =>
													updateRow(row.id, { value: event.target.value })
												}
												className={cn(
													"h-8 font-mono text-[13px]",
													masked && "text-muted-foreground",
												)}
												aria-label={`Value of ${row.key}`}
											/>
										</TableCell>
										{usage && (
											<TableCell className="py-1.5">
												<UsedBy usage={usage} name={row.key} />
											</TableCell>
										)}
										<TableCell className="py-1.5">
											<Switch
												checked={secret}
												disabled={readOnly}
												onCheckedChange={(checked) =>
													toggleSecret(row.key, checked)
												}
												aria-label={`Mark ${row.key} secret`}
											/>
										</TableCell>
										<TableCell className="py-1.5 text-right">
											<div className="flex items-center justify-end gap-0.5">
												{secret || masked ? (
													<Button
														type="button"
														variant="ghost"
														size="icon-sm"
														onClick={() => toggleShown(row)}
														aria-label={
															shown.has(row.key) ? "Hide value" : "Show value"
														}
														disabled={isRevealing}
													>
														{isRevealing && masked ? (
															<Loader2 className="size-3.5 animate-spin" />
														) : shown.has(row.key) ? (
															<EyeOffIcon className="size-3.5 text-muted-foreground" />
														) : (
															<EyeIcon className="size-3.5 text-muted-foreground" />
														)}
													</Button>
												) : (
													<span className="size-8" aria-hidden />
												)}
												{!readOnly && (
													<Button
														type="button"
														variant="ghost"
														size="icon-sm"
														onClick={() => removeRow(row)}
														aria-label={`Delete ${row.key}`}
														className="opacity-60 group-focus-within:opacity-100 group-hover:opacity-100"
													>
														<Trash2 className="size-3.5 text-muted-foreground" />
													</Button>
												)}
											</div>
										</TableCell>
									</TableRow>
								);
							})}
						</TableBody>
					</Table>
				</div>
			)}

			{!readOnly && (
				<div className="grid grid-cols-1 gap-2 sm:grid-cols-[32%_minmax(0,1fr)_auto]">
					<Input
						value={newKey}
						onChange={(event) => setNewKey(event.target.value)}
						onPaste={onPasteKey}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								addRow();
							}
						}}
						placeholder="NAME, or paste a .env"
						className="h-8 font-mono text-[13px]"
						aria-label="New variable name"
					/>
					<Input
						value={newValue}
						onChange={(event) => setNewValue(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								addRow();
							}
						}}
						placeholder="value"
						className="h-8 font-mono text-[13px]"
						aria-label="New variable value"
					/>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						onClick={addRow}
						disabled={!newKey.trim()}
					>
						<PlusIcon className="size-3.5" />
						Add
					</Button>
				</div>
			)}
		</div>
	);
};
