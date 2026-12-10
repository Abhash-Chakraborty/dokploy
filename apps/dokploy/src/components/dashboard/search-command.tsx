import { lazy, Suspense, useEffect, useState } from "react";

// The palette (cmdk, service icons, the project list query) is only needed once someone presses
// the shortcut, so it stays out of the root bundle and its query out of every page load.
const SearchCommandDialog = lazy(() => import("./search-command-dialog"));

export const SearchCommand = () => {
	const [open, setOpen] = useState(false);
	const [mounted, setMounted] = useState(false);

	useEffect(() => {
		const down = (e: KeyboardEvent) => {
			if (e.code === "KeyJ" && (e.metaKey || e.ctrlKey)) {
				e.preventDefault();
				setMounted(true);
				setOpen((open) => !open);
			}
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
