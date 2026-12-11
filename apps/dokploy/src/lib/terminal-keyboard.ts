import type { Terminal } from "@xterm/xterm";

// xterm's platform detection mistakes the bundled Next.js `process` polyfill
// for Node.js, so it never treats Option/Alt as third-level shift on macOS and
// swallows composed characters like Option+L (@ on German layouts).
// https://github.com/Dokploy/dokploy/issues/4297
export const fixMacOsAltKeys = (term: Terminal) => {
	if (!/Mac/.test(navigator.platform)) {
		return;
	}
	term.attachCustomKeyEventHandler((event) => {
		if (
			event.type === "keydown" &&
			event.altKey &&
			!event.ctrlKey &&
			!event.metaKey &&
			event.key.length === 1
		) {
			event.preventDefault();
			term.input(event.key);
			return false;
		}
		return true;
	});
};

const isMac = () =>
	typeof navigator !== "undefined" &&
	/Mac|iPhone|iPad/.test(navigator.platform);

export const copySelection = async (term: Terminal) => {
	const text = term.getSelection();
	if (!text) return false;
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return document.execCommand?.("copy") ?? false;
	}
};

export const pasteClipboard = async (term: Terminal) => {
	try {
		const text = await navigator.clipboard.readText();
		term.focus();
		if (!text) return false;
		term.paste(text);
		return true;
	} catch {
		term.focus();
		return false;
	}
};

/**
 * One key handler for every terminal, since xterm keeps only the last one
 * attached. Ctrl+C copies when text is selected and interrupts otherwise (as
 * in Windows Terminal); Ctrl/Cmd+Shift+C always copies. Ctrl/Cmd+V is left to
 * the browser, whose paste event xterm already handles without asking for
 * clipboard permission. Right click copies a selection or pastes.
 */
export const attachTerminalKeys = (
	term: Terminal,
	container: HTMLElement,
	options: { onFind?: () => void } = {},
) => {
	const mac = isMac();
	term.attachCustomKeyEventHandler((event) => {
		if (event.type !== "keydown") return true;
		const mod = mac ? event.metaKey : event.ctrlKey;
		const key = event.key.toLowerCase();
		if (mod && key === "c" && (event.shiftKey || term.hasSelection())) {
			event.preventDefault();
			void copySelection(term).then(() => term.clearSelection());
			return false;
		}
		if (mod && key === "v") return false;
		if (mod && event.shiftKey && key === "f" && options.onFind) {
			event.preventDefault();
			options.onFind();
			return false;
		}
		// See fixMacOsAltKeys.
		if (
			mac &&
			event.altKey &&
			!event.ctrlKey &&
			!event.metaKey &&
			event.key.length === 1
		) {
			event.preventDefault();
			term.input(event.key);
			return false;
		}
		return true;
	});
	const onContextMenu = (event: MouseEvent) => {
		event.preventDefault();
		if (term.hasSelection()) {
			void copySelection(term).then(() => term.clearSelection());
		} else {
			void pasteClipboard(term);
		}
	};
	container.addEventListener("contextmenu", onContextMenu);
	return () => container.removeEventListener("contextmenu", onContextMenu);
};
