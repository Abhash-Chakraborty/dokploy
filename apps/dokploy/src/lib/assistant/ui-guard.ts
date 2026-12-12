export const UI_TOOL_NAMES = [
	"ui_look",
	"ui_navigate",
	"ui_highlight",
	"ui_scroll_to",
	"ui_click",
	"ui_fill",
	"ui_act",
] as const;
export type UiToolName = (typeof UI_TOOL_NAMES)[number];

/** UI tools that change something on the page; read-only people never get them. */
export const UI_WRITE_TOOLS: readonly UiToolName[] = [
	"ui_click",
	"ui_fill",
	"ui_act",
];

export const isUiTool = (name: string): name is UiToolName =>
	(UI_TOOL_NAMES as readonly string[]).includes(name);

const ALLOWED_PREFIXES = ["/dashboard"];

/**
 * The assistant may only move between Dokploy's own pages. Anything with a
 * scheme, a host, a protocol-relative start, a backslash or control
 * characters is refused, and the path must land under an app prefix.
 * Returns the normalized path, or null when it isn't allowed.
 */
export const safeRoute = (raw: unknown): string | null => {
	if (typeof raw !== "string") return null;
	const path = raw.trim();
	if (!path.startsWith("/") || path.startsWith("//")) return null;
	if (
		path.includes("\\") ||
		[...path].some(
			(char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
		)
	) {
		return null;
	}
	if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return null;
	let url: URL;
	try {
		url = new URL(path, "https://dokploy.invalid");
	} catch {
		return null;
	}
	if (url.origin !== "https://dokploy.invalid") return null;
	const pathname = url.pathname.replace(/\/{2,}/g, "/");
	if (
		!ALLOWED_PREFIXES.some(
			(prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
		)
	) {
		return null;
	}
	return `${pathname}${url.search}${url.hash}`;
};

const DESTRUCTIVE_WORDS =
	/\b(delete|remove|stop|rollback|roll back|destroy|drop|prune|purge|revoke|kill|reset|uninstall|disable|rotate|clear)\b/i;

export interface UiTargetInfo {
	id?: string;
	label?: string;
	/** Set by the page with data-agent-destructive. */
	destructive?: boolean;
}

/** Whether a press or a change on this target waits for the person's approval. */
export const uiActionNeedsApproval = (
	tool: UiToolName,
	target: UiTargetInfo,
	options: { approveAllWrites?: boolean } = {},
) => {
	if (!UI_WRITE_TOOLS.includes(tool)) return false;
	if (options.approveAllWrites) return true;
	if (target.destructive) return true;
	const words = `${target.id ?? ""} ${target.label ?? ""}`.replace(
		/[-_:.]/g,
		" ",
	);
	return DESTRUCTIVE_WORDS.test(words);
};

const VISION_MODEL =
	/(gpt-4o|gpt-4\.1|gpt-5|o3|o4|claude|gemini|vision|llava|pixtral|qwen.*vl|llama-3\.2.*vision|grok)/i;

/** Whether a model takes images. Unknown models get images as a text note. */
export const supportsVision = (model: string | null | undefined) =>
	!!model && VISION_MODEL.test(model);
