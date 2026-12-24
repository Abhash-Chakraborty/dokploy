import {
	ChevronDown,
	ChevronUp,
	ClipboardPaste,
	Copy,
	Eraser,
	Maximize2,
	Minimize2,
	RotateCcw,
	Search,
	ShieldCheck,
	X,
} from "lucide-react";
import {
	lazy,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import LocalServerConfig from "../dashboard/settings/web-server/local-server-config";
import type {
	TerminalConnectionStatus,
	TerminalHandle,
} from "../dashboard/settings/web-server/terminal";

const Terminal = lazy(() =>
	import("../dashboard/settings/web-server/terminal").then((e) => ({
		default: e.Terminal,
	})),
);

const getTerminalKey = () => `terminal-${Date.now()}`;
const PREFS_KEY = "dokploy.terminal";
const FONT_SIZES = [11, 12, 13, 14, 15, 16, 18, 20];

type Prefs = { fontSize: number; asRoot: boolean; copyOnSelect: boolean };
const DEFAULT_PREFS: Prefs = {
	fontSize: 13,
	asRoot: true,
	copyOnSelect: false,
};

const readPrefs = (): Prefs => {
	try {
		return {
			...DEFAULT_PREFS,
			...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}"),
		};
	} catch {
		return DEFAULT_PREFS;
	}
};

function usePrefs() {
	const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
	useEffect(() => setPrefs(readPrefs()), []);
	const update = useCallback((patch: Partial<Prefs>) => {
		setPrefs((current) => {
			const next = { ...current, ...patch };
			try {
				localStorage.setItem(PREFS_KEY, JSON.stringify(next));
			} catch {}
			return next;
		});
	}, []);
	return [prefs, update] as const;
}

interface TerminalServerSelectProps {
	value: string;
	onChange: (value: string) => void;
	className?: string;
}

export const TerminalServerSelect = ({
	value,
	onChange,
	className,
}: TerminalServerSelectProps) => {
	const { data: servers } = api.server.all.useQuery();
	return (
		<Select value={value} onValueChange={onChange}>
			<SelectTrigger className={className ?? "w-56"}>
				<SelectValue placeholder="Select a server" />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="local">Dokploy server (local)</SelectItem>
				{servers?.map((server) => (
					<SelectItem key={server.serverId} value={server.serverId}>
						{server.name}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
};

interface TerminalViewProps {
	defaultServerId?: string;
	className?: string;
	serverId?: string;
	onServerChange?: (value: string) => void;
	showSelector?: boolean;
	/** Fill the parent's height and keep the scroll inside the terminal only. */
	fillHeight?: boolean;
	heightClassName?: string;
}

function ToolButton({
	label,
	shortcut,
	onClick,
	active,
	disabled,
	children,
}: {
	label: string;
	shortcut?: string;
	onClick: () => void;
	active?: boolean;
	disabled?: boolean;
	children: ReactNode;
}) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label={label}
					aria-pressed={active}
					disabled={disabled}
					onClick={onClick}
					className={cn(
						"rounded-lg text-[#a1a1a1] hover:bg-white/8 hover:text-[#ededed]",
						active && "bg-white/10 text-[#ededed]",
					)}
				>
					{children}
				</Button>
			</TooltipTrigger>
			<TooltipContent side="bottom">
				{label}
				{shortcut && (
					<span className="ml-2 font-mono text-[11px] opacity-60">
						{shortcut}
					</span>
				)}
			</TooltipContent>
		</Tooltip>
	);
}

const STATUS_COPY: Record<TerminalConnectionStatus, string> = {
	connecting: "Connecting",
	connected: "Connected",
	disconnected: "Closed",
	error: "Disconnected",
};

export const TerminalView = ({
	defaultServerId = "local",
	className,
	serverId: controlledServerId,
	onServerChange,
	showSelector = true,
	fillHeight = false,
	heightClassName = "h-[60vh]",
}: TerminalViewProps) => {
	const [internalServerId, setInternalServerId] =
		useState<string>(defaultServerId);
	const [terminalKey, setTerminalKey] = useState<string>(getTerminalKey());
	const [status, setStatus] = useState<TerminalConnectionStatus>("connecting");
	const [reason, setReason] = useState<string | undefined>();
	const [size, setSize] = useState<{ cols: number; rows: number } | null>(null);
	const [prefs, setPrefs] = usePrefs();
	const [searchOpen, setSearchOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [full, setFull] = useState(false);
	const frameRef = useRef<HTMLDivElement>(null);
	const termApi = useRef<TerminalHandle>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const terminalId = `terminal-${useId().replaceAll(":", "")}`;
	const { data: servers } = api.server.all.useQuery();

	const serverId = controlledServerId ?? internalServerId;
	const isLocalServer = serverId === "local";
	const server = servers?.find((s) => s.serverId === serverId);
	const serverName = isLocalServer ? "this server" : (server?.name ?? serverId);
	const loginUser = isLocalServer ? undefined : server?.username;
	// An inactive server is external hosting, where there is no root to become.
	const canElevate =
		isLocalServer ||
		(loginUser && loginUser !== "root" && server?.serverStatus !== "inactive");

	const onStatusChange = useCallback(
		(next: TerminalConnectionStatus, why?: string) => {
			setStatus(next);
			setReason(why);
		},
		[],
	);

	const reconnect = useCallback(() => {
		setStatus("connecting");
		setReason(undefined);
		setTerminalKey(getTerminalKey());
	}, []);

	const handleServerChange = (value: string) => {
		if (onServerChange) onServerChange(value);
		else setInternalServerId(value);
		reconnect();
	};

	useEffect(() => {
		const onChange = () =>
			setFull(document.fullscreenElement === frameRef.current);
		document.addEventListener("fullscreenchange", onChange);
		return () => document.removeEventListener("fullscreenchange", onChange);
	}, []);

	useEffect(() => {
		const el = frameRef.current;
		if (!el) return;
		const open = () => {
			setSearchOpen(true);
			requestAnimationFrame(() => searchRef.current?.select());
		};
		el.addEventListener("terminal-find", open, true);
		return () => el.removeEventListener("terminal-find", open, true);
	}, []);

	const toggleFull = () => {
		if (document.fullscreenElement) void document.exitFullscreen();
		else void frameRef.current?.requestFullscreen?.();
	};

	const copy = async () => {
		if (!termApi.current?.hasSelection()) {
			toast("Select text in the terminal first");
			return;
		}
		if (await termApi.current.copy()) toast.success("Copied");
	};

	const paste = async () => {
		if (!(await termApi.current?.paste())) {
			toast("Press Ctrl+V in the terminal to paste", {
				description: "The browser didn't allow reading the clipboard here.",
			});
		}
	};

	const stepFont = (dir: 1 | -1) => {
		const i = FONT_SIZES.indexOf(prefs.fontSize);
		const next =
			FONT_SIZES[
				Math.min(FONT_SIZES.length - 1, Math.max(0, (i < 0 ? 2 : i) + dir))
			] ?? 13;
		setPrefs({ fontSize: next });
		termApi.current?.setFontSize(next);
	};

	const closeSearch = () => {
		setSearchOpen(false);
		termApi.current?.clearSearch();
		termApi.current?.focus();
	};

	const down = status === "error" || status === "disconnected";

	return (
		<TooltipProvider delayDuration={500}>
			<div
				className={cn(
					"flex min-w-0 flex-col gap-2",
					fillHeight ? "min-h-0 flex-1" : heightClassName,
					className,
				)}
			>
				{showSelector && (
					<TerminalHostPicker value={serverId} onChange={handleServerChange} />
				)}
				<div
					ref={frameRef}
					className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/8 bg-[#0a0a0a] text-[#ededed] shadow-[inset_0_1px_0_#ffffff0f]"
				>
					<div className="flex min-w-0 items-center gap-1 border-b border-white/8 px-2 py-1.5">
						<div className="flex min-w-0 shrink-0 items-center gap-2 pl-1.5 font-mono text-xs text-[#a1a1a1] max-sm:max-w-[45%]">
							<span
								className={cn(
									"size-2 shrink-0 rounded-full",
									status === "connected"
										? "bg-[#45d483] shadow-[0_0_8px_#45d48399]"
										: status === "connecting"
											? "animate-pulse bg-[#f5a524]"
											: "bg-[#ff6166]",
								)}
							/>
							<span className="truncate">
								{prefs.asRoot && canElevate ? "root" : (loginUser ?? "user")}@
								{serverName}
							</span>
						</div>
						<div className="no-scrollbar ml-auto flex min-w-0 items-center gap-0.5 overflow-x-auto overflow-y-hidden">
							{canElevate && (
								<ToolButton
									label={
										prefs.asRoot
											? "Opening as root (sudo). Click for your own user"
											: "Open as root with sudo"
									}
									active={prefs.asRoot}
									onClick={() => {
										setPrefs({ asRoot: !prefs.asRoot });
										reconnect();
									}}
								>
									<ShieldCheck className="size-4" />
								</ToolButton>
							)}
							<ToolButton
								label="Find"
								shortcut="Ctrl+Shift+F"
								active={searchOpen}
								onClick={() =>
									searchOpen
										? closeSearch()
										: frameRef.current?.dispatchEvent(
												new CustomEvent("terminal-find"),
											)
								}
							>
								<Search className="size-4" />
							</ToolButton>
							<ToolButton
								label="Copy selection"
								shortcut="Ctrl+C"
								onClick={copy}
							>
								<Copy className="size-4" />
							</ToolButton>
							<ToolButton label="Paste" shortcut="Ctrl+V" onClick={paste}>
								<ClipboardPaste className="size-4" />
							</ToolButton>
							<ToolButton
								label="Clear screen"
								onClick={() => termApi.current?.clear()}
							>
								<Eraser className="size-4" />
							</ToolButton>
							<span className="mx-1 hidden h-4 w-px bg-white/10 sm:block" />
							<div className="hidden items-center sm:flex">
								<ToolButton
									label="Smaller text"
									disabled={prefs.fontSize <= FONT_SIZES[0]!}
									onClick={() => stepFont(-1)}
								>
									<span className="text-[11px] font-semibold">A</span>
								</ToolButton>
								<span className="w-6 text-center font-mono text-[11px] text-[#7d7d7d] tabular-nums">
									{prefs.fontSize}
								</span>
								<ToolButton
									label="Larger text"
									disabled={prefs.fontSize >= FONT_SIZES.at(-1)!}
									onClick={() => stepFont(1)}
								>
									<span className="text-[15px] font-semibold">A</span>
								</ToolButton>
							</div>
							<ToolButton
								label={
									prefs.copyOnSelect
										? "Copy on select is on"
										: "Copy text as soon as it's selected"
								}
								active={prefs.copyOnSelect}
								onClick={() => setPrefs({ copyOnSelect: !prefs.copyOnSelect })}
							>
								<span className="font-mono text-[10px] font-semibold">SEL</span>
							</ToolButton>
							<span className="mx-1 h-4 w-px bg-white/10" />
							{isLocalServer && <LocalServerConfig onSave={reconnect} />}
							<ToolButton label="Reconnect" onClick={reconnect}>
								<RotateCcw className="size-4" />
							</ToolButton>
							<ToolButton
								label={full ? "Exit full screen" : "Full screen"}
								onClick={toggleFull}
							>
								{full ? (
									<Minimize2 className="size-4" />
								) : (
									<Maximize2 className="size-4" />
								)}
							</ToolButton>
						</div>
					</div>

					{searchOpen && (
						<div className="absolute top-12 right-3 z-10 flex items-center gap-1 rounded-xl border border-white/10 bg-[#121212f0] p-1 shadow-[0_16px_48px_#00000073] backdrop-blur t-route">
							<Search className="ml-2 size-3.5 text-[#7d7d7d]" />
							<input
								ref={searchRef}
								value={query}
								placeholder="Find in output"
								aria-label="Find in terminal output"
								onChange={(event) => {
									setQuery(event.target.value);
									termApi.current?.findNext(event.target.value);
								}}
								onKeyDown={(event) => {
									if (event.key === "Escape") closeSearch();
									if (event.key === "Enter") {
										if (event.shiftKey) termApi.current?.findPrevious(query);
										else termApi.current?.findNext(query);
									}
								}}
								className="h-7 w-44 bg-transparent px-1 font-mono text-xs text-[#ededed] outline-none placeholder:text-[#616161]"
							/>
							<ToolButton
								label="Previous match"
								shortcut="Shift+Enter"
								onClick={() => termApi.current?.findPrevious(query)}
							>
								<ChevronUp className="size-4" />
							</ToolButton>
							<ToolButton
								label="Next match"
								shortcut="Enter"
								onClick={() => termApi.current?.findNext(query)}
							>
								<ChevronDown className="size-4" />
							</ToolButton>
							<ToolButton label="Close" shortcut="Esc" onClick={closeSearch}>
								<X className="size-4" />
							</ToolButton>
						</div>
					)}

					<div className="relative min-h-0 flex-1">
						<Suspense
							fallback={
								<p className="p-4 font-mono text-xs text-[#7d7d7d]">Starting</p>
							}
						>
							<Terminal
								id={terminalId}
								key={terminalKey}
								ref={termApi}
								serverId={serverId}
								asRoot={!!canElevate && prefs.asRoot}
								fontSize={prefs.fontSize}
								copyOnSelect={prefs.copyOnSelect}
								onStatusChange={onStatusChange}
								onSizeChange={setSize}
							/>
						</Suspense>
						{down && (
							<div className="t-route absolute inset-x-0 bottom-0 flex justify-center p-4">
								<div className="flex max-w-full items-center gap-3 rounded-xl border border-white/10 bg-[#121212f0] py-2 pr-2 pl-4 shadow-[0_24px_64px_#0009] backdrop-blur">
									<span className="size-2 shrink-0 rounded-full bg-[#ff6166]" />
									<div className="min-w-0 text-[13px]">
										<p className="font-medium">
											{status === "disconnected"
												? "Session closed"
												: "Couldn't stay connected"}
										</p>
										{reason && (
											<p className="truncate text-xs text-[#a1a1a1]">
												{reason}
											</p>
										)}
									</div>
									<Button
										size="sm"
										onClick={reconnect}
										className="rounded-lg bg-[#ededed] text-[#0a0a0a] hover:bg-white"
									>
										<RotateCcw className="size-3.5" />
										Reconnect
									</Button>
								</div>
							</div>
						)}
					</div>

					<div
						className="flex items-center gap-3 border-t border-white/8 px-3.5 py-1.5 font-mono text-[11px] text-[#7d7d7d]"
						aria-live="polite"
					>
						<span>{STATUS_COPY[status]}</span>
						{size && (
							<span className="tabular-nums">
								{size.cols}×{size.rows}
							</span>
						)}
						<span className="mr-12 ml-auto hidden truncate md:block">
							Ctrl+C copies a selection · right click pastes
						</span>
					</div>
				</div>
			</div>
		</TooltipProvider>
	);
};

/** One pill per host, so switching servers is a single click. */
export const TerminalHostPicker = ({
	value,
	onChange,
}: {
	value: string;
	onChange: (value: string) => void;
}) => {
	const { data: servers } = api.server.all.useQuery();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const hosts = [
		{ id: "local", name: "This server", active: true },
		...(servers ?? []).map((server) => ({
			id: server.serverId,
			name: server.name,
			// Self-hosted, inactive means external hosting, which keeps its shell.
			active:
				(server.serverStatus === "active" || isCloud === false) &&
				!!server.sshKeyId,
		})),
	];
	return (
		<div
			className="no-scrollbar -mx-1 flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain px-1"
			role="tablist"
		>
			{hosts.map((host) => (
				<button
					key={host.id}
					type="button"
					role="tab"
					aria-selected={value === host.id}
					disabled={!host.active}
					onClick={() => onChange(host.id)}
					className={cn(
						"t-press inline-flex h-8 shrink-0 items-center gap-2 rounded-full px-3 text-[13px] whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50",
						value === host.id && "bg-accent text-foreground",
					)}
				>
					<span
						className={cn(
							"size-1.5 rounded-full",
							host.active ? "bg-status-running" : "bg-status-stopped",
						)}
					/>
					{host.name}
				</button>
			))}
		</div>
	);
};
