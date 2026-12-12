import { createAgent } from "@ui-sdk/react/agent";
import {
	safeRoute,
	type UiTargetInfo,
	type UiToolName,
	uiActionNeedsApproval,
} from "~/lib/assistant/ui-guard";

export type CursorState = {
	visible: boolean;
	x: number;
	y: number;
	label: string;
	pressing: boolean;
	ring: { top: number; left: number; width: number; height: number } | null;
};

const IDLE: CursorState = {
	visible: false,
	x: 0,
	y: 0,
	label: "",
	pressing: false,
	ring: null,
};

let cursor = IDLE;
const listeners = new Set<() => void>();
const setCursor = (patch: Partial<CursorState>) => {
	cursor = { ...cursor, ...patch };
	for (const listener of listeners) listener();
};
export const cursorStore = {
	get: () => cursor,
	subscribe: (listener: () => void) => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	},
	hide: () => setCursor(IDLE),
};

export type AskApproval = (
	summary: string,
	signal: AbortSignal,
) => Promise<boolean>;

export interface UiRunContext {
	signal: AbortSignal;
	navigate: (path: string) => void;
	ask: AskApproval;
	approveAllWrites: boolean;
}

let current: UiRunContext | null = null;

let bridge: ReturnType<typeof createAgent> | null = null;
const getBridge = () => {
	bridge ??= createAgent({
		allow: async (step, { signal }) => {
			if (!current) return false;
			const target = { id: step.ref, label: step.label };
			const pressLike = ["press", "toggle", "setValue", "setChecked", "remove"];
			if (
				step.confirm ||
				(pressLike.includes(step.action) &&
					uiActionNeedsApproval("ui_act", target, {
						approveAllWrites: current.approveAllWrites,
					}))
			) {
				return current.ask(
					step.confirm ?? `${step.action} on "${step.label ?? step.ref}"`,
					signal,
				);
			}
			return true;
		},
	});
	return bridge;
};

const PANEL = "[data-assistant-panel]";

const visible = (element: Element) => {
	if (element.closest(PANEL)) return false;
	const rect = element.getBoundingClientRect();
	return rect.width > 0 && rect.height > 0;
};

const labelOf = (element: Element) =>
	(
		element.getAttribute("aria-label") ??
		(element instanceof HTMLInputElement ||
		element instanceof HTMLTextAreaElement
			? element.placeholder ||
				(element.id &&
					document.querySelector(`label[for="${CSS.escape(element.id)}"]`)
						?.textContent) ||
				element.name
			: element.textContent) ??
		""
	)
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 80);

const info = (element: Element): UiTargetInfo => ({
	id: element.getAttribute("data-agent-id") ?? undefined,
	label: labelOf(element),
	destructive:
		element.hasAttribute("data-agent-destructive") ||
		element.getAttribute("data-variant") === "destructive",
});

const CONTROLS =
	"button, a[href], [role=button], [role=tab], [role=menuitem], input, textarea, select";

/**
 * A data-agent-id first, then a control whose name matches, exact before
 * partial. To give the assistant a stable target, add
 * data-agent-id="area:name" (nav:projects, service:deploy, env:editor) to the
 * control; data-agent-destructive makes pressing it wait for approval.
 */
export const findTarget = (target: string): HTMLElement | null => {
	const byId = [
		...document.querySelectorAll(`[data-agent-id="${CSS.escape(target)}"]`),
	].find(visible);
	if (byId) return byId as HTMLElement;
	const wanted = target.toLowerCase().trim();
	const controls = [...document.querySelectorAll(CONTROLS)].filter(visible);
	const exact = controls.find(
		(element) => labelOf(element).toLowerCase() === wanted,
	);
	if (exact) return exact as HTMLElement;
	const partial = controls.find((element) =>
		labelOf(element).toLowerCase().includes(wanted),
	);
	return (partial as HTMLElement) ?? null;
};

const wait = (ms: number, signal: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		if (signal.aborted) return reject(new Error("Stopped"));
		const timer = setTimeout(resolve, ms);
		signal.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				reject(new Error("Stopped"));
			},
			{ once: true },
		);
	});

// Pages load their data after the route changes, so a control the model just
// saw (or expects after ui_navigate) can take a moment to render.
const waitForTarget = async (target: string, signal: AbortSignal) => {
	for (let tries = 0; tries < 15; tries++) {
		const element = findTarget(target);
		if (element) return element;
		await wait(200, signal);
	}
	return null;
};

const reduced = () =>
	typeof window !== "undefined" &&
	window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const moveTo = async (
	element: HTMLElement,
	label: string,
	signal: AbortSignal,
) => {
	element.scrollIntoView({
		block: "center",
		behavior: reduced() ? "auto" : "smooth",
	});
	await wait(reduced() ? 0 : 260, signal);
	const rect = element.getBoundingClientRect();
	setCursor({
		visible: true,
		x: rect.left + Math.min(rect.width / 2, 40),
		y: rect.top + rect.height / 2,
		label,
		ring: {
			top: rect.top - 4,
			left: rect.left - 4,
			width: rect.width + 8,
			height: rect.height + 8,
		},
	});
	await wait(reduced() ? 60 : 420, signal);
};

const look = () => {
	const targets = [...document.querySelectorAll("[data-agent-id]")]
		.filter(visible)
		.slice(0, 60)
		.map(info);
	const controls = [
		...document.querySelectorAll("main button, main [role=tab]"),
	]
		.filter(visible)
		.map(labelOf)
		.filter(Boolean);
	const components = getBridge()
		.snapshot()
		.filter((component) => !component.offPage)
		.slice(0, 60)
		.map(({ ref, component, label, value, checked, actions }) => ({
			ref,
			component,
			label,
			value,
			checked,
			actions,
		}));
	return {
		ok: true,
		path: `${location.pathname}${location.search}`,
		title: document.title,
		targets,
		buttons: [...new Set(controls)].slice(0, 40),
		components,
	};
};

const setNativeValue = (
	element: HTMLInputElement | HTMLTextAreaElement,
	value: string,
) => {
	const proto =
		element instanceof HTMLTextAreaElement
			? HTMLTextAreaElement.prototype
			: HTMLInputElement.prototype;
	Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
	element.dispatchEvent(new Event("input", { bubbles: true }));
	element.dispatchEvent(new Event("change", { bubbles: true }));
};

const LABELS: Record<UiToolName, string> = {
	ui_look: "Looking",
	ui_navigate: "Opening",
	ui_highlight: "Pointing at",
	ui_scroll_to: "Scrolling to",
	ui_click: "Pressing",
	ui_fill: "Typing into",
	ui_act: "Using",
};

/**
 * Runs one UI tool call on this page. Every failure comes back as
 * `{ ok: false, error }` so the model can read it and try something else.
 */
export const runUiCall = async (
	tool: UiToolName,
	input: Record<string, unknown>,
	context: UiRunContext,
): Promise<Record<string, unknown>> => {
	current = context;
	const { signal } = context;
	try {
		if (tool === "ui_look") return look();
		if (tool === "ui_navigate") {
			const path = safeRoute(input.path);
			if (!path) {
				return { ok: false, error: "Only Dokploy pages can be opened." };
			}
			setCursor({
				visible: true,
				label: `${LABELS[tool]} ${path}`,
				ring: null,
			});
			context.navigate(path);
			await wait(700, signal);
			return { ok: true, path: location.pathname };
		}
		if (tool === "ui_act") {
			const steps = Array.isArray(input.steps) ? input.steps : [];
			const ref = (steps[0] as { ref?: string } | undefined)?.ref;
			const element = ref ? findTarget(ref) : null;
			if (element) await moveTo(element, `${LABELS[tool]} ${ref}`, signal);
			setCursor({ pressing: true });
			const result = await getBridge().act(
				{ steps: steps as never },
				{ signal },
			);
			return { ...result, appeared: undefined, open: undefined };
		}
		const target = String(input.target ?? "");
		const element = await waitForTarget(target, signal);
		if (!element) {
			return {
				ok: false,
				error: `Nothing called "${target}" is on this page. Call ui_look to see what is.`,
			};
		}
		const name = info(element);
		await moveTo(
			element,
			`${LABELS[tool]} ${name.label || name.id || target}`,
			signal,
		);
		if (tool === "ui_highlight") {
			if (typeof input.note === "string") {
				setCursor({ label: input.note.slice(0, 120) });
			}
			await wait(1600, signal);
			return { ok: true, target: name };
		}
		if (tool === "ui_scroll_to") return { ok: true, target: name };
		if (
			uiActionNeedsApproval(tool, name, {
				approveAllWrites: context.approveAllWrites,
			})
		) {
			const approved = await context.ask(
				`${tool === "ui_fill" ? "Type into" : "Press"} "${name.label || name.id}"`,
				signal,
			);
			if (!approved) return { ok: false, error: "The person said no." };
		}
		if (tool === "ui_click") {
			if (element instanceof HTMLAnchorElement) {
				const href = element.getAttribute("href") ?? "";
				if (
					element.origin !== location.origin ||
					!safeRoute(new URL(element.href).pathname) ||
					/^\s*javascript:/i.test(href)
				) {
					return { ok: false, error: "That link leaves Dokploy." };
				}
			}
			setCursor({ pressing: true });
			await wait(140, signal);
			element.click();
			setCursor({ pressing: false });
			await wait(300, signal);
			return { ok: true, pressed: name, path: location.pathname };
		}
		if (
			!(element instanceof HTMLInputElement) &&
			!(element instanceof HTMLTextAreaElement)
		) {
			return { ok: false, error: "That isn't a text field." };
		}
		if (element instanceof HTMLInputElement && element.type === "password") {
			return { ok: false, error: "Password fields are for the person." };
		}
		element.focus();
		setNativeValue(element, String(input.value ?? ""));
		return { ok: true, filled: name };
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		};
	} finally {
		setCursor({ pressing: false });
		if (signal.aborted) cursorStore.hide();
	}
};
