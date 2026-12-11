import { useEffect } from "react";

// The palette and the assistant load lazily, so their buttons in the shell
// signal them through window events instead of importing them.
type ShellEvent = "dokploy:open-search" | "dokploy:open-assistant";

const emit = (name: ShellEvent) => window.dispatchEvent(new Event(name));

export const openSearch = () => emit("dokploy:open-search");
export const openAssistant = () => emit("dokploy:open-assistant");

export const useShellEvent = (name: ShellEvent, handler: () => void) => {
	useEffect(() => {
		window.addEventListener(name, handler);
		return () => window.removeEventListener(name, handler);
	}, [name, handler]);
};

export const isMac = () =>
	typeof navigator !== "undefined" &&
	/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
