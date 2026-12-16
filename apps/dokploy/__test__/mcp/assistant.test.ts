import { readFileSync } from "node:fs";
import path from "node:path";
import {
	type AssistantPolicy,
	actionCapDenial,
	DEFAULT_ASSISTANT_POLICY,
	normalizeAssistantPolicy,
} from "@dokploy/server/services/abhash/agents/assistant";
import { MASK } from "@dokploy/server/services/abhash/agents/redact";
import { describe, expect, it, vi } from "vitest";
import {
	type AssistantAction,
	assistantToolList,
	buildAssistantTools,
	clip,
	isDestructive,
	isReadOnly,
	type ToolTrace,
} from "../../server/mcp/assistant";
import { TOOLS, TOOLS_BY_NAME } from "../../server/mcp/tools";

vi.mock("@dokploy/server/services/application", () => ({
	findApplicationById: vi.fn().mockResolvedValue({
		env: "TOKEN=stored\nPORT=3000",
		buildArgs: "NODE_ENV=production",
		buildSecrets: "NPM_TOKEN=abc",
		createEnvFile: true,
	}),
}));

type Executable = {
	execute: (
		args: Record<string, unknown>,
		options: unknown,
	) => Promise<unknown>;
};

const policyWith = (patch: Partial<AssistantPolicy> = {}) =>
	normalizeAssistantPolicy({ ...DEFAULT_ASSISTANT_POLICY, ...patch });

const setup = (
	mode: "ask" | "propose" | "act",
	caller: unknown = {},
	options: {
		policy?: AssistantPolicy;
		gate?: () => ReturnType<typeof actionCapDenial>;
	} = {},
) => {
	const actions: AssistantAction[] = [];
	const trace: ToolTrace[] = [];
	const onAction = vi.fn();
	const tools = buildAssistantTools(caller as never, {
		mode,
		policy: options.policy ?? policyWith(),
		actions,
		trace,
		gate: options.gate,
		onAction,
	});
	return { tools, actions, trace, onAction };
};

const call = (tools: Record<string, unknown>, name: string, args = {}) =>
	(tools[name] as Executable).execute(args, { toolCallId: "1", messages: [] });

describe("assistant modes", () => {
	it("offers no write tool in Ask mode", () => {
		const { tools } = setup("ask");
		const offered = Object.keys(tools);
		expect(offered.length).toBeGreaterThan(0);
		for (const name of offered) {
			expect(isReadOnly(TOOLS_BY_NAME.get(name) as never)).toBe(true);
		}
		for (const write of TOOLS.filter((entry) => !isReadOnly(entry))) {
			expect(offered).not.toContain(write.name);
		}
	});

	it("offers every tool in Propose and Act", () => {
		for (const mode of ["propose", "act"] as const) {
			expect(Object.keys(setup(mode).tools).sort()).toEqual(
				TOOLS.map((entry) => entry.name).sort(),
			);
		}
	});

	it("records a write as a proposal without running it in Propose mode", async () => {
		const deploy = vi.fn();
		const { tools, actions } = setup("propose", { application: { deploy } });
		const result = await call(tools, "deploy_application", {
			applicationId: "app-1",
		});
		expect(deploy).not.toHaveBeenCalled();
		expect(result).toMatchObject({ status: "awaiting_confirmation" });
		expect(actions).toEqual([
			expect.objectContaining({
				tool: "deploy_application",
				status: "proposed",
				summary: "Deploy application · applicationId app-1",
			}),
		]);
	});

	it("runs a safe write on its own in Act mode and audits it", async () => {
		const deploy = vi.fn().mockResolvedValue(true);
		const { tools, actions, onAction } = setup("act", {
			application: { deploy },
		});
		await call(tools, "deploy_application", { applicationId: "app-1" });
		expect(deploy).toHaveBeenCalledWith({ applicationId: "app-1" });
		expect(actions[0]).toMatchObject({ status: "done" });
		expect(onAction).toHaveBeenCalledWith(
			expect.objectContaining({ tool: "deploy_application", status: "done" }),
		);
	});

	it("never runs a destructive step on its own in Act mode", async () => {
		const run = vi.fn();
		const saveEnvironment = vi.fn();
		const { tools, actions } = setup("act", {
			fleet: { run },
			application: { saveEnvironment, one: vi.fn() },
		});
		await call(tools, "run_on_servers", {
			serverIds: ["s1"],
			command: "docker system prune -af",
		});
		await call(tools, "set_environment_variables", {
			applicationId: "a",
			env: "A=1",
		});
		expect(run).not.toHaveBeenCalled();
		expect(saveEnvironment).not.toHaveBeenCalled();
		expect(actions.map((action) => action.status)).toEqual([
			"needs_approval",
			"needs_approval",
		]);
	});

	it("treats deletes, stops, prunes, rollbacks and secrets as destructive", () => {
		const fake = (name: string) =>
			({ name, annotations: { destructiveHint: false } }) as never;
		for (const name of [
			"delete_application",
			"stop_service",
			"remove_domain",
			"rollback_deployment",
			"prune_images",
			"create_secret",
		]) {
			expect(isDestructive(fake(name))).toBe(true);
		}
		expect(isDestructive(fake("deploy_application"))).toBe(false);
		expect(isDestructive(TOOLS_BY_NAME.get("create_secret") as never)).toBe(
			true,
		);
	});

	it("holds writes the policy marks, even safe ones, in Act mode", async () => {
		const deploy = vi.fn();
		const { tools, actions } = setup(
			"act",
			{ application: { deploy } },
			{ policy: policyWith({ approveTools: ["deploy_application"] }) },
		);
		await call(tools, "deploy_application", { applicationId: "app-1" });
		expect(deploy).not.toHaveBeenCalled();
		expect(actions[0]?.status).toBe("needs_approval");

		const all = setup(
			"act",
			{ application: { deploy } },
			{ policy: policyWith({ approveAllWrites: true }) },
		);
		await call(all.tools, "deploy_application", { applicationId: "app-1" });
		expect(deploy).not.toHaveBeenCalled();
	});
});

describe("assistant policy", () => {
	it("leaves out tools the organization turned off", () => {
		const policy = policyWith({
			disabledTools: ["deploy_application", "list_servers"],
		});
		const offered = Object.keys(setup("act", {}, { policy }).tools);
		expect(offered).not.toContain("deploy_application");
		expect(offered).not.toContain("list_servers");
		expect(offered).toContain("list_projects");
	});

	it("never offers a tool that reveals secret values", () => {
		const revealing = {
			name: "reveal_secret",
			description: "Shows a secret's value. Test only.",
			annotations: { readOnlyHint: true },
			inputSchema: { type: "object" as const, properties: {} },
			revealsSecrets: true,
			run: vi.fn(),
		};
		TOOLS.push(revealing);
		try {
			for (const mode of ["ask", "propose", "act"] as const) {
				expect(
					assistantToolList(mode, policyWith()).map((entry) => entry.name),
				).not.toContain("reveal_secret");
			}
		} finally {
			TOOLS.pop();
		}
	});

	it("stops running actions once the daily cap is reached", async () => {
		const deploy = vi.fn().mockResolvedValue(true);
		let used = 0;
		const policy = policyWith({
			caps: { messages: null, actions: 1, tokens: null },
		});
		const { tools, actions, onAction } = setup(
			"act",
			{ application: { deploy } },
			{
				policy,
				gate: () => actionCapDenial(policy.caps, used++),
			},
		);
		await call(tools, "deploy_application", { applicationId: "a" });
		const second = await call(tools, "deploy_application", {
			applicationId: "b",
		});
		expect(deploy).toHaveBeenCalledTimes(1);
		expect(second).toMatchObject({ status: "blocked" });
		expect(actions[1]).toMatchObject({ status: "blocked" });
		expect(actions[1]?.note).toMatch(/Daily cap reached/);
		expect(onAction).toHaveBeenCalledTimes(2);
	});

	it("caps tool calls per request", async () => {
		const all = vi.fn().mockResolvedValue([]);
		const policy = policyWith({ maxSteps: 1 });
		const { tools } = setup("ask", { project: { all } }, { policy });
		for (let i = 0; i < 3; i++) await call(tools, "list_projects");
		const over = await call(tools, "list_projects");
		expect(all).toHaveBeenCalledTimes(3);
		expect(String(over)).toMatch(/used all its tool calls/);
	});
});

describe("assistant results", () => {
	it("masks secrets in every tool result before the model sees them", async () => {
		const one = vi.fn().mockResolvedValue({
			name: "web",
			env: "DATABASE_URL=postgres://app:hunter2@db:5432/app\nPORT=3000",
			registry: { password: "registry-pass", username: "bot" },
			customGitSSHKey: {
				privateKey:
					"-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----",
			},
			webhookSecret: "whsec_123",
		});
		const { tools } = setup("ask", { application: { one } });
		const result = String(
			await call(tools, "get_application", { applicationId: "a" }),
		);
		expect(result).not.toContain("hunter2");
		expect(result).not.toContain("registry-pass");
		expect(result).not.toContain("BEGIN OPENSSH");
		expect(result).not.toContain("whsec_123");
		expect(result).toContain("PORT=");
		expect(result).toContain(MASK);
	});

	it("masks tokens in job logs", async () => {
		const log = vi.fn().mockResolvedValue({
			text: "cloning with ghp_abcdefghijklmnopqrstuvwxyz0123456789\nAuthorization: Bearer eyJhbGciOi.eyJzdWIiOi.sig12345678",
		});
		const { tools } = setup("ask", { abhashJobs: { log } });
		const result = String(await call(tools, "get_job_log", { id: "j" }));
		expect(result).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
		expect(result).not.toContain("eyJhbGciOi");
	});

	it("reports failures as text, with secrets masked", async () => {
		const all = vi
			.fn()
			.mockRejectedValue(new Error("connect postgres://u:s3cret@h failed"));
		const { tools, trace } = setup("ask", { project: { all } });
		const failed = await call(tools, "list_projects");
		expect(String(failed)).toMatch(/^Error: /);
		expect(String(failed)).not.toContain("s3cret");
		expect(trace[0]?.ok).toBe(false);
	});

	it("clips large results", () => {
		const big = clip({ data: "x".repeat(50_000) });
		expect(big.length).toBeLessThan(13_000);
		expect(big).toContain("truncated");
	});
});

describe("assistant acts as the person", () => {
	// A recording stand-in for the user's tRPC caller: every procedure a
	// tool touches shows up in `paths`.
	const recordingCaller = (paths: string[]) => {
		const make = (prefix: string[]): unknown =>
			new Proxy(() => undefined, {
				get: (_target, key) =>
					typeof key === "string" ? make([...prefix, key]) : undefined,
				apply: async () => {
					paths.push(prefix.join("."));
					return {};
				},
			});
		return make([]);
	};

	type Schema = {
		type?: string;
		enum?: unknown[];
		items?: Schema;
		properties?: Record<string, Schema>;
	};
	const sample = (schema: Schema): unknown => {
		if (schema.enum?.length) return schema.enum[0];
		if (schema.type === "array")
			return [schema.items ? sample(schema.items) : "x"];
		if (schema.type === "boolean") return false;
		if (schema.type === "number" || schema.type === "integer") return 1;
		if (schema.type === "object" || schema.properties)
			return Object.fromEntries(
				Object.entries(schema.properties ?? {}).map(([k, v]) => [k, sample(v)]),
			);
		return "x";
	};

	it("runs every tool through the caller built from the user's session", async () => {
		for (const entry of TOOLS) {
			const paths: string[] = [];
			const args = sample(entry.inputSchema as Schema) as Record<
				string,
				unknown
			>;
			await entry.run(recordingCaller(paths) as never, args).catch(() => {});
			expect(paths.length, entry.name).toBeGreaterThan(0);
		}
	});

	it("writes variables back without losing masked values or build settings", async () => {
		const saveEnvironment = vi.fn().mockResolvedValue(true);
		const one = vi.fn().mockResolvedValue({});
		await TOOLS_BY_NAME.get("set_environment_variables")?.run(
			{ application: { one, saveEnvironment } } as never,
			{ applicationId: "a", env: `TOKEN=${MASK}\nPORT=8080` },
		);
		expect(one).toHaveBeenCalledWith({ applicationId: "a" });
		expect(saveEnvironment).toHaveBeenCalledWith({
			applicationId: "a",
			env: "TOKEN=stored\nPORT=8080",
			buildArgs: "NODE_ENV=production",
			buildSecrets: "NPM_TOKEN=abc",
			createEnvFile: true,
		});
	});

	it("keeps tool modules free of direct service calls", () => {
		for (const file of [
			"tools.ts",
			"abhash-tools.ts",
			"args.ts",
			"service-tools.ts",
			"resource-tools.ts",
		]) {
			const source = readFileSync(
				path.join(__dirname, "../../server/mcp", file),
				"utf8",
			);
			const imports = [
				...source.matchAll(/^import ([\s\S]+?) from "(.+)";$/gm),
			];
			for (const [, what, from] of imports) {
				const allowed =
					what?.startsWith("type ") ||
					from?.startsWith("./") ||
					from?.endsWith("/agents/redact") ||
					// Read only to keep stored values when env is written back;
					// the write itself goes through the caller.
					(what?.includes("findApplicationById") &&
						from === "@dokploy/server/services/application");
				expect(allowed, `${file}: ${from}`).toBe(true);
			}
		}
	});
});
