import { ClipboardAddon } from "@xterm/addon-clipboard";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { type ITheme, Terminal as XTerm } from "@xterm/xterm";
import type React from "react";
import { useEffect, useImperativeHandle, useRef } from "react";
import "@xterm/xterm/css/xterm.css";
import {
	attachTerminalKeys,
	copySelection,
	pasteClipboard,
} from "~/lib/terminal-keyboard";
import { api as trpc } from "~/utils/api";

const RESIZE_MESSAGE_PREFIX = "\u0000dokploy-resize:";

export type TerminalConnectionStatus =
	"connecting" | "connected" | "disconnected" | "error";

export type TerminalHandle = {
	copy: () => Promise<boolean>;
	paste: () => Promise<boolean>;
	clear: () => void;
	findNext: (query: string) => boolean;
	findPrevious: (query: string) => boolean;
	clearSearch: () => void;
	setFontSize: (size: number) => void;
	focus: () => void;
	hasSelection: () => boolean;
};

interface Props {
	id: string;
	serverId: string;
	asRoot?: boolean;
	fontSize?: number;
	copyOnSelect?: boolean;
	onStatusChange?: (status: TerminalConnectionStatus, reason?: string) => void;
	onSizeChange?: (size: { cols: number; rows: number }) => void;
	ref?: React.Ref<TerminalHandle>;
}

// Geist-like ink: near-black ground, soft white text, and an ANSI set whose
// colours stay apart on dark (blue and cyan, red and magenta).
export const TERMINAL_THEME: ITheme = {
	background: "#0a0a0a",
	foreground: "#ededed",
	cursor: "#ededed",
	cursorAccent: "#0a0a0a",
	selectionBackground: "#52a8ff4d",
	selectionInactiveBackground: "#52a8ff26",
	black: "#1a1a1a",
	red: "#ff6166",
	green: "#45d483",
	yellow: "#f5a524",
	blue: "#52a8ff",
	magenta: "#c472fb",
	cyan: "#3cd6d6",
	white: "#d4d4d4",
	brightBlack: "#5e5e5e",
	brightRed: "#ff8a8e",
	brightGreen: "#6fe3a1",
	brightYellow: "#ffc24d",
	brightBlue: "#7cc0ff",
	brightMagenta: "#d69bff",
	brightCyan: "#6fe8e8",
	brightWhite: "#ffffff",
};

const SEARCH_DECORATIONS = {
	matchBackground: "#f5a52440",
	matchBorder: "#f5a52480",
	matchOverviewRuler: "#f5a524",
	activeMatchBackground: "#f5a524",
	activeMatchBorder: "#f5a524",
	activeMatchColorOverviewRuler: "#f5a524",
};

/Mac|iPhone|iPad/.test(navigator.platform);

export const Terminal: React.FC<Props> = ({
	id,
	serverId,
	asRoot = false,
	fontSize = 13,
	copyOnSelect = false,
	onStatusChange,
	onSizeChange,
	ref,
}) => {
	const termRef = useRef<HTMLDivElement>(null);
	const api = useRef<TerminalHandle | null>(null);
	const { client } = trpc.useUtils();
	const live = useRef({ copyOnSelect, onSizeChange });
	live.current = { copyOnSelect, onSizeChange };

	useImperativeHandle(ref, () => ({
		copy: () => api.current?.copy() ?? Promise.resolve(false),
		paste: () => api.current?.paste() ?? Promise.resolve(false),
		clear: () => api.current?.clear(),
		findNext: (q) => api.current?.findNext(q) ?? false,
		findPrevious: (q) => api.current?.findPrevious(q) ?? false,
		clearSearch: () => api.current?.clearSearch(),
		setFontSize: (s) => api.current?.setFontSize(s),
		focus: () => api.current?.focus(),
		hasSelection: () => api.current?.hasSelection() ?? false,
	}));

	useEffect(() => {
		const start = () => {
			onStatusChange?.("connecting");
			const container = termRef.current;
			if (!container) return;
			container.replaceChildren();

			// The app's own mono font has known metrics when xterm measures a cell;
			// an unloaded first choice clipped wide glyphs such as the zsh arrow.
			const appMono = getComputedStyle(document.documentElement)
				.getPropertyValue("--font-geist-mono")
				.trim();
			const term = new XTerm({
				cursorBlink: true,
				cursorStyle: "bar",
				cursorInactiveStyle: "outline",
				lineHeight: 1.3,
				// The server side is a real PTY that already sends \r\n; converting
				// again moved the cursor and broke zsh's prompt redraws.
				convertEol: false,
				rescaleOverlappingGlyphs: true,
				allowProposedApi: true,
				macOptionIsMeta: true,
				rightClickSelectsWord: false,
				fontFamily: [appMono, "ui-monospace", "Menlo", "Consolas", "monospace"]
					.filter(Boolean)
					.join(", "),
				fontSize,
				scrollback: 10000,
				smoothScrollDuration: 80,
				theme: TERMINAL_THEME,
			});

			const addonFit = new FitAddon();
			const search = new SearchAddon();
			term.loadAddon(addonFit);
			term.loadAddon(new ClipboardAddon());
			term.loadAddon(search);
			term.loadAddon(
				new WebLinksAddon((event, uri) => {
					if (event.metaKey || event.ctrlKey)
						window.open(uri, "_blank", "noopener");
				}),
			);
			term.open(container);

			// The terminal lives inside a flex column that can measure 0x0 on the
			// first paint; only fit once the container has a real size.
			let disposed = false;
			const safeFit = () => {
				if (disposed) return;
				if (container.clientWidth <= 0 || container.clientHeight <= 0) return;
				try {
					addonFit.fit();
				} catch {
					// Renderer not ready yet; the ResizeObserver retries on next layout.
				}
			};
			const safeWrite = (data: string | Uint8Array) => {
				if (!disposed) term.write(data);
			};

			const copy = () => copySelection(term);

			const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
			// Measure before connecting: the server starts the shell at the size it
			// is given, and a resize sent before the socket opened was dropped.
			safeFit();
			const urlParams = new URLSearchParams();
			urlParams.set("serverId", serverId);
			urlParams.set("cols", String(term.cols));
			urlParams.set("rows", String(term.rows));
			if (asRoot) urlParams.set("asRoot", "1");
			const ws = new WebSocket(
				`${protocol}//${window.location.host}/terminal?${urlParams}`,
			);
			ws.binaryType = "arraybuffer";

			const send = (data: string) => {
				if (ws.readyState === WebSocket.OPEN) ws.send(data);
			};
			const paste = () => pasteClipboard(term);

			const detachKeys = attachTerminalKeys(term, container, {
				onFind: () =>
					container.dispatchEvent(
						new CustomEvent("terminal-find", { bubbles: true }),
					),
			});

			const selectionDisposable = term.onSelectionChange(() => {
				if (live.current.copyOnSelect && term.hasSelection()) void copy();
			});

			const sendSize = () => {
				send(
					`${RESIZE_MESSAGE_PREFIX}${JSON.stringify({ cols: term.cols, rows: term.rows })}`,
				);
				live.current.onSizeChange?.({ cols: term.cols, rows: term.rows });
			};
			ws.addEventListener("open", () => {
				onStatusChange?.("connected");
				safeFit();
				sendSize();
				term.focus();
			});
			void document.fonts?.ready.then(() => {
				safeFit();
				sendSize();
			});

			const inputDisposable = term.onData(send);
			const resizeDisposable = term.onResize(sendSize);

			ws.addEventListener("message", async (event) => {
				if (typeof event.data === "string") return safeWrite(event.data);
				if (event.data instanceof ArrayBuffer)
					return safeWrite(new Uint8Array(event.data));
				if (event.data instanceof Blob)
					safeWrite(new Uint8Array(await event.data.arrayBuffer()));
			});
			ws.addEventListener("close", (event) => {
				if (disposed) return;
				onStatusChange?.(
					event.code === 1000 ? "disconnected" : "error",
					event.reason || undefined,
				);
			});
			ws.addEventListener("error", () => {
				if (!disposed) onStatusChange?.("error");
			});

			const resizeObserver = new ResizeObserver(safeFit);
			resizeObserver.observe(container);

			api.current = {
				copy,
				paste,
				clear: () => {
					term.clear();
					term.focus();
				},
				findNext: (q) =>
					q ? search.findNext(q, { decorations: SEARCH_DECORATIONS }) : false,
				findPrevious: (q) =>
					q
						? search.findPrevious(q, { decorations: SEARCH_DECORATIONS })
						: false,
				clearSearch: () => {
					search.clearDecorations();
					term.clearSelection();
				},
				setFontSize: (size) => {
					term.options.fontSize = size;
					safeFit();
				},
				focus: () => term.focus(),
				hasSelection: () => term.hasSelection(),
			};

			return () => {
				disposed = true;
				api.current = null;
				resizeObserver.disconnect();
				detachKeys();
				inputDisposable.dispose();
				resizeDisposable.dispose();
				selectionDisposable.dispose();
				if (
					ws.readyState === WebSocket.OPEN ||
					ws.readyState === WebSocket.CONNECTING
				) {
					ws.close(1000, "Terminal switched or closed");
				}
				term.dispose();
			};
		};
		// Created a frame late: a mount that is undone at once (Suspense) then
		// never builds an xterm whose deferred refresh outlives dispose()
		// (xtermjs/xterm.js#5011).
		let stop: (() => void) | undefined;
		let cancelled = false;
		const frame = requestAnimationFrame(() => {
			// Shells are DevOps-only and want a recent "confirm it's you",
			// which only a tRPC call can ask for. Without access the socket
			// itself explains why it closed.
			void client.devops.unlock
				.mutate({ area: "shell" })
				.catch(() => undefined)
				.finally(() => {
					if (!cancelled) stop = start();
				});
		});
		return () => {
			cancelled = true;
			cancelAnimationFrame(frame);
			stop?.();
		};
	}, [id, onStatusChange, serverId, asRoot, client]);

	return (
		<div className="h-full min-h-0 w-full overflow-hidden py-3 pr-1 pl-4">
			<div id={id} ref={termRef} className="h-full min-h-0 w-full" />
		</div>
	);
};
