import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";

const WIDTH_KEY = "assistant.width";
const OPEN_KEY = "assistant.open";
export const MIN_WIDTH = 360;
export const maxWidth = () =>
	typeof window === "undefined" ? 720 : Math.round(window.innerWidth * 0.5);
export const clampWidth = (width: number) =>
	Math.round(
		Math.min(Math.max(width, MIN_WIDTH), Math.max(MIN_WIDTH, maxWidth())),
	);

type AssistantDock = {
	open: boolean;
	setOpen: (open: boolean) => void;
	toggle: () => void;
	width: number;
	setWidth: (width: number) => void;
	fullscreen: boolean;
	setFullscreen: (full: boolean) => void;
	resizing: boolean;
	setResizing: (resizing: boolean) => void;
	acting: boolean;
	setActing: (acting: boolean) => void;
	streaming: boolean;
	setStreaming: (streaming: boolean) => void;
};

const Context = createContext<AssistantDock | null>(null);

const readNumber = (key: string, fallback: number) => {
	if (typeof window === "undefined") return fallback;
	const value = Number(window.localStorage.getItem(key));
	return Number.isFinite(value) && value > 0 ? value : fallback;
};

/** Lives in the dashboard layout, so the panel stays open across pages. */
export const AssistantProvider = ({ children }: { children: ReactNode }) => {
	const [open, setOpenState] = useState(
		() =>
			typeof window !== "undefined" &&
			window.localStorage.getItem(OPEN_KEY) === "true",
	);
	const [width, setWidthState] = useState(() =>
		clampWidth(readNumber(WIDTH_KEY, 420)),
	);
	const [fullscreen, setFullscreen] = useState(false);
	const [resizing, setResizing] = useState(false);
	const [acting, setActing] = useState(false);
	const [streaming, setStreaming] = useState(false);

	const setOpen = useCallback((next: boolean) => {
		setOpenState(next);
		if (!next) setFullscreen(false);
		window.localStorage.setItem(OPEN_KEY, String(next));
	}, []);
	const toggle = useCallback(() => {
		setOpenState((was) => {
			window.localStorage.setItem(OPEN_KEY, String(!was));
			if (was) setFullscreen(false);
			return !was;
		});
	}, []);
	const setWidth = useCallback((next: number) => {
		const value = clampWidth(next);
		setWidthState(value);
		window.localStorage.setItem(WIDTH_KEY, String(value));
	}, []);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (
				(event.ctrlKey || event.metaKey) &&
				!event.altKey &&
				!event.shiftKey &&
				event.key.toLowerCase() === "i"
			) {
				event.preventDefault();
				toggle();
			}
		};
		const onResize = () => setWidthState((was) => clampWidth(was));
		window.addEventListener("keydown", onKey);
		window.addEventListener("resize", onResize);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("resize", onResize);
		};
	}, [toggle]);

	const value = useMemo(
		() => ({
			open,
			setOpen,
			toggle,
			width,
			setWidth,
			fullscreen,
			setFullscreen,
			resizing,
			setResizing,
			acting,
			setActing,
			streaming,
			setStreaming,
		}),
		[
			open,
			setOpen,
			toggle,
			width,
			setWidth,
			fullscreen,
			resizing,
			acting,
			streaming,
		],
	);
	return <Context.Provider value={value}>{children}</Context.Provider>;
};

export const useAssistantDock = () => {
	const value = useContext(Context);
	if (!value) throw new Error("useAssistantDock needs AssistantProvider");
	return value;
};
