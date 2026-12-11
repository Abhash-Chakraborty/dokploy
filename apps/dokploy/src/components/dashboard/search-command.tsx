import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useShellEvent } from "~/components/layouts/shell-events";

// The palette (cmdk, service icons, the project list query) is only needed once someone presses
// the shortcut, so it stays out of the root bundle and its query out of every page load.
const SearchCommandDialog = lazy(() => import("./search-command-dialog"));

export const SearchCommand = () => {
	const [open, setOpen] = useState(false);
	const [mounted, setMounted] = useState(false);

	const show = useCallback(() => {
		setMounted(true);
		setOpen(true);
	}, []);
	useShellEvent("dokploy:open-search", show);

	useEffect(() => {
		const down = (e: KeyboardEvent) => {
			if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
			if (e.code !== "KeyK" && e.code !== "KeyJ") return;
			// Shells and code editors use Ctrl+K and Ctrl+J themselves.
			if ((e.target as Element | null)?.closest?.(".xterm, .cm-editor")) return;
			e.preventDefault();
			setMounted(true);
			setOpen((open) => !open);
		};

		document.addEventListener("keydown", down);
		return () => document.removeEventListener("keydown", down);
	}, []);

	if (!mounted) {
		return null;
	}
	return (
		<Suspense fallback={null}>
			<SearchCommandDialog open={open} onOpenChange={setOpen} />
		</Suspense>
	);
};
