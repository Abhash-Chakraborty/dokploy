import {
	type AssistantPolicy,
	accessDenial,
	accessLevel,
	DEFAULT_ASSISTANT_POLICY,
	modesFor,
	normalizeAssistantPolicy,
	toolAllowed,
	toolGroup,
} from "@dokploy/server/services/abhash/agents/assistant";
import {
	claimFrom,
	splitForEdit,
	splitForRegenerate,
	titleFrom,
} from "@dokploy/server/services/abhash/agents/threads";
import { describe, expect, it, vi } from "vitest";
import {
	type AssistantAction,
	assistantToolList,
	buildAssistantTools,
	type ToolTrace,
} from "../../server/mcp/assistant";
import { historyForModel } from "../../server/mcp/assistant-turn";
import {
	buildUiTools,
	resolveMentions,
	settleUi,
	uiToolNames,
	waitForUi,
} from "../../server/mcp/assistant-ui";
import {
	MAX_MENTIONS,
	mentionToken,
	parseMentions,
	plainMentions,
} from "../../src/lib/assistant/mentions";
import { expandSlash } from "../../src/lib/assistant/slash";
import {
	safeRoute,
	supportsVision,
	uiActionNeedsApproval,
} from "../../src/lib/assistant/ui-guard";

const policyWith = (patch: Partial<AssistantPolicy> = {}) =>
	normalizeAssistantPolicy({ ...DEFAULT_ASSISTANT_POLICY, ...patch });

type Executable = {
	execute: (
		args: Record<string, unknown>,
		options: unknown,
	) => Promise<unknown>;
};
const run = (
	tools: Record<string, unknown>,
	name: string,
	args = {},
	id = "call-1",
) =>
	(tools[name] as Executable).execute(args, { toolCallId: id, messages: [] });

const message = (id: string, role: "user" | "assistant", position: number) => ({
	id,
	role,
	position,
});

describe("chat threads", () => {
	it("names a chat after its first line, without mention markup", () => {
		expect(titleFrom("\n  Why is @[web](application:a1) down?\nmore")).toBe(
			"Why is web down?",
		);
		expect(titleFrom("")).toBe("New chat");
		expect(titleFrom("x".repeat(100))).toHaveLength(60);
	});

	it("drops the edited message and everything after it", () => {
		const thread = [
			message("u1", "user", 0),
			message("a1", "assistant", 1),
			message("u2", "user", 2),
			message("a2", "assistant", 3),
		];
		const { keep, drop } = splitForEdit(thread, "u2");
		expect(keep.map((m) => m.id)).toEqual(["u1", "a1"]);
		expect(drop.map((m) => m.id)).toEqual(["u2", "a2"]);
	});

	it("only edits the person's own messages", () => {
		const thread = [message("u1", "user", 0), message("a1", "assistant", 1)];
		expect(() => splitForEdit(thread, "a1")).toThrow(/your own messages/);
		expect(() => splitForEdit(thread, "nope")).toThrow(/isn't in this chat/);
	});

	it("answers the last question again, dropping only the old answer", () => {
		const thread = [
			message("a2", "assistant", 3),
			message("u1", "user", 0),
			message("a1", "assistant", 1),
			message("u2", "user", 2),
		];
		const { question, drop } = splitForRegenerate(thread);
		expect(question.id).toBe("u2");
		expect(drop.map((m) => m.id)).toEqual(["a2"]);
		expect(() => splitForRegenerate([])).toThrow();
	});

	it("feeds earlier turns to the model with names, notes and tools used", () => {
		const history = historyForModel([
			{
				role: "user",
				content: "Check @[api](application:a1)",
				parts: {
					attachments: [{ kind: "text", name: "build.log", data: "boom" }],
				},
			},
			{
				role: "assistant",
				content: "It failed.",
				parts: { tools: [{ id: "t", tool: "list_deployments", input: {} }] },
			},
		] as never);
		expect(history[0]?.content).toContain("Check @api");
		expect(history[0]?.content).toContain("Attached build.log");
		expect(history[1]?.content).toContain("Tools used: list_deployments");
	});
});

describe("assistant levels and tool groups", () => {
	const person = { userId: "u1", role: "member" };

	it("lets a person's own level win over their role's", () => {
		const policy = policyWith({
			levels: { roles: { member: "read" }, users: { u1: "full" } },
		});
		expect(accessLevel(policy, person)).toBe("full");
		expect(accessLevel(policy, { userId: "u2", role: "member" })).toBe("read");
	});

	it("keeps read-only people to Ask and turns Off into a denial", () => {
		const policy = policyWith({
			levels: { roles: { member: "read" }, users: {} },
		});
		expect(modesFor(policy, accessLevel(policy, person))).toEqual(["ask"]);
		const off = policyWith({ levels: { roles: {}, users: { u1: "off" } } });
		expect(accessLevel(off, person)).toBe("off");
		expect(accessDenial(off, person)).toMatchObject({ code: "FORBIDDEN" });
	});

	it("falls back to the older everyone and role lists", () => {
		expect(accessLevel(policyWith(), person)).toBe("full");
		expect(
			accessLevel(policyWith({ everyone: false, roles: ["admin"] }), person),
		).toBe("off");
		expect(accessLevel(policyWith({ enabled: false }), person)).toBe("off");
	});

	it("drops unknown levels and groups from stored policies", () => {
		const policy = normalizeAssistantPolicy({
			levels: { roles: { member: "god" as never }, users: {} },
			groups: ["deploy", "nope" as never],
		});
		expect(policy.levels.roles).toEqual({});
		expect(policy.groups).toEqual(["deploy"]);
	});

	it("sorts tools into groups and keeps the basics for everyone", () => {
		expect(toolGroup("deploy_application")).toBe("deploy");
		expect(toolGroup("set_environment_variables")).toBe("env");
		expect(toolGroup("sync_ci_secrets")).toBe("ci");
		expect(toolGroup("add_domain")).toBe("domains");
		expect(toolGroup("apply_firewall")).toBe("servers");
		expect(toolGroup("run_backup")).toBe("backups");
		expect(toolGroup("list_leaked_keys")).toBe("security");
		expect(toolGroup("ui_click")).toBe("ui");
		expect(toolGroup("list_projects")).toBeNull();
		expect(toolGroup("read_service_logs")).toBeNull();
	});

	it("hides a turned-off group's tools, read-only ones too", () => {
		const policy = policyWith({ groups: ["env", "ci"] });
		const names = assistantToolList("act", policy).map((entry) => entry.name);
		expect(names).not.toContain("deploy_application");
		expect(names).not.toContain("list_deployments");
		expect(names).toContain("set_environment_variables");
		expect(names).toContain("list_projects");
		expect(toolAllowed(policy, "ui_look")).toBe(false);
	});

	it("offers no write tool to a read-only person", () => {
		const policy = policyWith({
			levels: { roles: { member: "read" }, users: {} },
		});
		const [mode] = modesFor(policy, accessLevel(policy, person));
		const offered = assistantToolList(mode ?? "ask", policy);
		expect(offered.every((entry) => entry.annotations?.readOnlyHint)).toBe(
			true,
		);
		expect(uiToolNames(false)).toEqual([
			"ui_look",
			"ui_navigate",
			"ui_highlight",
			"ui_scroll_to",
		]);
	});
});

describe("approval routing", () => {
	const setup = (mode: "propose" | "act", policy = policyWith()) => {
		const actions: AssistantAction[] = [];
		const trace: ToolTrace[] = [];
		const onPending = vi.fn();
		const onAction = vi.fn();
		const caller = {
			application: { deploy: vi.fn().mockResolvedValue(true) },
			rollback: { rollback: vi.fn() },
		};
		const tools = buildAssistantTools(caller as never, {
			mode,
			policy,
			actions,
			trace,
			onPending,
			onAction,
		});
		return { tools, actions, onPending, onAction, caller };
	};

	it("sends a destructive step to the chat with the call's id", async () => {
		const { tools, onPending, caller } = setup("act");
		await run(tools, "rollback", { rollbackId: "r1" }, "call-7");
		expect(caller.rollback.rollback).not.toHaveBeenCalled();
		expect(onPending).toHaveBeenCalledWith(
			expect.objectContaining({
				id: "call-7",
				tool: "rollback",
				status: "needs_approval",
				destructive: true,
			}),
		);
	});

	it("holds every write when the organization asks for approval on all", async () => {
		const { tools, onPending, caller } = setup(
			"act",
			policyWith({ approveAllWrites: true }),
		);
		await run(tools, "deploy_application", { applicationId: "a1" });
		expect(caller.application.deploy).not.toHaveBeenCalled();
		expect(onPending).toHaveBeenCalledWith(
			expect.objectContaining({ status: "needs_approval" }),
		);
	});

	it("runs exactly the recorded step once, and refuses a second claim", () => {
		const stored = [
			{
				id: "s1",
				tool: "rollback",
				args: { rollbackId: "r1" },
				summary: "Rollback",
				destructive: true,
				status: "needs_approval" as const,
			},
		];
		const first = claimFrom(stored, "s1", "done");
		expect(first.action.args).toEqual({ rollbackId: "r1" });
		expect(first.actions[0]?.status).toBe("done");
		expect(() => claimFrom(first.actions, "s1", "done")).toThrow(
			/already done/,
		);
		expect(() => claimFrom(stored, "other", "denied")).toThrow();
		expect(claimFrom(stored, "s1", "denied").actions[0]?.status).toBe("denied");
	});
});

describe("UI action guard", () => {
	it("keeps navigation inside Dokploy's own pages", () => {
		expect(safeRoute("/dashboard/projects")).toBe("/dashboard/projects");
		expect(safeRoute("/dashboard//settings/../projects?x=1")).toBe(
			"/dashboard/projects?x=1",
		);
		for (const bad of [
			"https://evil.test/dashboard",
			"//evil.test/dashboard",
			"javascript:alert(1)",
			"/\\evil.test",
			"/api/trpc/user.remove",
			"/dashboard/../api/x",
			"dashboard/projects",
			"/dashboard\n/x",
			42,
		]) {
			expect(safeRoute(bad)).toBeNull();
		}
	});

	it("asks before pressing anything destructive", () => {
		expect(uiActionNeedsApproval("ui_click", { label: "Delete service" })).toBe(
			true,
		);
		expect(uiActionNeedsApproval("ui_click", { id: "service:stop" })).toBe(
			true,
		);
		expect(uiActionNeedsApproval("ui_click", { label: "Roll back" })).toBe(
			true,
		);
		expect(
			uiActionNeedsApproval("ui_click", { label: "Open", destructive: true }),
		).toBe(true);
		expect(uiActionNeedsApproval("ui_click", { id: "service:deploy" })).toBe(
			false,
		);
		expect(uiActionNeedsApproval("ui_highlight", { label: "Delete" })).toBe(
			false,
		);
		expect(
			uiActionNeedsApproval(
				"ui_fill",
				{ label: "Name" },
				{ approveAllWrites: true },
			),
		).toBe(true);
	});

	it("refuses to open an outside page before it reaches the browser", async () => {
		const send = vi.fn();
		const onResult = vi.fn();
		const tools = buildUiTools({
			names: ["ui_navigate"],
			userId: "u1",
			send,
			onResult,
		});
		const result = await run(tools, "ui_navigate", {
			path: "https://evil.test",
		});
		expect(send).not.toHaveBeenCalled();
		expect(result).toMatchObject({ ok: false });
		expect(onResult).toHaveBeenCalled();
	});

	it("waits for the page's answer and only takes it from the same person", async () => {
		const send = vi.fn();
		const tools = buildUiTools({ names: ["ui_click"], userId: "u1", send });
		const pending = run(
			tools,
			"ui_click",
			{ target: "service:deploy" },
			"ui-1",
		);
		await vi.waitFor(() => expect(send).toHaveBeenCalled());
		expect(settleUi("someone-else", "ui-1", { ok: true })).toBe(false);
		expect(settleUi("u1", "ui-1", { ok: true, pressed: "Deploy" })).toBe(true);
		expect(await pending).toContain("Deploy");
	});

	it("gives up when stopped", async () => {
		const controller = new AbortController();
		const waiting = waitForUi("u1", "ui-2", controller.signal);
		controller.abort();
		expect(await waiting).toMatchObject({ ok: false });
	});

	it("only sends images to models that can see them", () => {
		expect(supportsVision("gpt-4o-mini")).toBe(true);
		expect(supportsVision("claude-sonnet-4")).toBe(true);
		expect(supportsVision("mistral-small")).toBe(false);
		expect(supportsVision(undefined)).toBe(false);
	});
});

describe("mentions and commands", () => {
	it("parses distinct mentions and shows them as names", () => {
		const web = { kind: "application" as const, id: "a1", label: "web" };
		const text = `Why is ${mentionToken(web)} slow on ${mentionToken({ kind: "server", id: "s1", label: "box [1]" })}? ${mentionToken(web)}`;
		expect(parseMentions(text)).toEqual([
			web,
			{ kind: "server", id: "s1", label: "box  1" },
		]);
		expect(plainMentions(text)).toBe("Why is @web slow on @box  1? @web");
		expect(parseMentions("@[x](user:u1) @[y](application:../etc)")).toEqual([]);
		const many = Array.from({ length: 12 }, (_, i) =>
			mentionToken({ kind: "project", id: `p${i}`, label: `p${i}` }),
		).join(" ");
		expect(parseMentions(many)).toHaveLength(MAX_MENTIONS);
	});

	it("resolves mentions with the person's own caller", async () => {
		const caller = {
			application: {
				one: vi.fn().mockResolvedValue({
					name: "web",
					applicationStatus: "done",
					env: "SECRET=abc",
					password: "hunter2",
				}),
			},
			server: { one: vi.fn().mockRejectedValue(new Error("FORBIDDEN")) },
		};
		const text = await resolveMentions(caller, [
			{ kind: "application", id: "a1", label: "web" },
			{ kind: "server", id: "s1", label: "db-box" },
		]);
		expect(caller.application.one).toHaveBeenCalledWith({
			applicationId: "a1",
		});
		expect(text).toContain('"applicationStatus":"done"');
		expect(text).not.toContain("hunter2");
		expect(text).not.toContain("SECRET=abc");
		expect(text).toContain(
			'server "db-box" (id s1): not available to this person',
		);
		expect(await resolveMentions(caller, [])).toBe("");
	});

	it("expands slash commands", () => {
		expect(expandSlash("/deploy web")?.prompt).toMatch(/^Deploy web\./);
		expect(expandSlash("/logs")?.prompt).toContain("the service on this page");
		expect(expandSlash("/explain-ci")?.prompt).toContain(
			"latest failed CI job and",
		);
		expect(expandSlash("/new")).toMatchObject({ prompt: null });
		expect(expandSlash("/unknown")).toBeNull();
		expect(expandSlash("hello /deploy")).toBeNull();
	});
});
