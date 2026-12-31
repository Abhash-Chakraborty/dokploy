import type { IncomingMessage, ServerResponse } from "node:http";
import {
	getMcpOAuthConfig,
	getMcpResourceMetadataUrl,
	validateRequest,
} from "@dokploy/server";
import { resolveActor } from "@dokploy/server/services/abhash/agents";
import { appRouter } from "@/server/api/root";
import { toolErrorMessage } from "@/server/mcp/tool-errors";
import { TOOLS, TOOLS_BY_NAME } from "@/server/mcp/tools";
import { readBody, sendJson } from "../http";

/**
 * Model Context Protocol endpoint.
 *
 * Speaks JSON-RPC 2.0 over a single POST, which is all the streamable-HTTP
 * transport needs for a stateless read-only tool server. Implemented directly
 * rather than through the MCP SDK so the fork doesn't take a new runtime
 * dependency for it.
 *
 * Authentication reuses validateRequest, so an `x-api-key` header (a Dokploy
 * API key) or a session cookie both work, and tools run through the same tRPC
 * caller as the dashboard — an agent gets exactly the permissions of the key
 * it presented, never more. An app the user approved through OAuth (when an
 * admin has turned that on) counts as a key, not as the person.
 */

const PROTOCOL_VERSION = "2025-06-18";
// Next's default API body limit, which this endpoint used to run under.
const MAX_BODY_SIZE = 1024 * 1024;
const SERVER_INFO = { name: "dokploy", version: "1.0.0" };

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
	jsonrpc?: string;
	id?: JsonRpcId;
	method?: string;
	params?: Record<string, unknown>;
}

const ok = (id: JsonRpcId, result: unknown) => ({
	jsonrpc: "2.0" as const,
	id,
	result,
});

const fail = (id: JsonRpcId, code: number, message: string) => ({
	jsonrpc: "2.0" as const,
	id,
	error: { code, message },
});

/** MCP returns tool failures as content with isError, not as protocol errors. */
const toolFailure = (message: string) => ({
	content: [{ type: "text", text: message }],
	isError: true,
});

const handleMessage = async (
	message: JsonRpcRequest,
	caller: ReturnType<typeof appRouter.createCaller>,
) => {
	const id = message.id ?? null;

	switch (message.method) {
		case "initialize":
			return ok(id, {
				protocolVersion: PROTOCOL_VERSION,
				capabilities: { tools: { listChanged: false } },
				serverInfo: SERVER_INFO,
				instructions:
					"Tools for this Dokploy instance, with exactly the permissions of your API key. Call list_projects first to discover projects and environments, then list_services for what runs in one. To ship a service: create_application (or create_compose / create_database), set_build_settings, set_build_variables and set_environment_variables, add_domain and set_domain_dns, then deploy_application and wait_for_deployment. A refused call names the missing right; an admin has to grant it, so don't retry.",
			});

		case "notifications/initialized":
		case "notifications/cancelled":
			// Notifications carry no id and expect no response.
			return null;

		case "ping":
			return ok(id, {});

		case "tools/list":
			return ok(id, {
				tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({
					name,
					description,
					inputSchema,
					annotations,
				})),
			});

		case "tools/call": {
			const name = message.params?.name;
			if (typeof name !== "string") {
				return fail(id, -32602, "`name` is required");
			}
			const tool = TOOLS_BY_NAME.get(name);
			if (!tool) {
				return fail(id, -32602, `Unknown tool: ${name}`);
			}

			const args =
				(message.params?.arguments as Record<string, unknown> | undefined) ??
				{};

			try {
				const result = await tool.run(caller, args);
				return ok(id, {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
					isError: false,
				});
			} catch (error) {
				return ok(id, toolFailure(toolErrorMessage(error, tool.needs)));
			}
		}

		default:
			return fail(id, -32601, `Method not found: ${message.method}`);
	}
};

export default async function handler(
	req: IncomingMessage,
	res: ServerResponse,
) {
	if (req.method !== "POST") {
		res.setHeader("Allow", "POST");
		sendJson(res, 405, { message: "Use POST for MCP requests." });
		return;
	}

	const { session, user, ...rest } = (await validateRequest(req, {
		allowOAuth: true,
	})) as Awaited<ReturnType<typeof validateRequest>> & {
		apiKey?: { id: string; name?: string | null };
	};
	if (!user || !session) {
		const oauth = await getMcpOAuthConfig();
		if (oauth) {
			const error = req.headers.authorization ? ', error="invalid_token"' : "";
			res.setHeader(
				"WWW-Authenticate",
				`Bearer resource_metadata="${getMcpResourceMetadataUrl(oauth)}"${error}`,
			);
		}
		sendJson(res, 401, {
			message: "Unauthorized. Send a Dokploy API key as x-api-key.",
		});
		return;
	}

	const parsed = await readBody(req, res, MAX_BODY_SIZE);
	if (!parsed) return;

	const caller = appRouter.createCaller({
		req: req as never,
		res: res as never,
		db: null as never,
		session: {
			...session,
			activeOrganizationId: session.activeOrganizationId || "",
		} as never,
		user: user as never,
		// Agents and API keys never receive credentials; see redactForActor.
		actor: await resolveActor({ user, apiKey: rest.apiKey }),
	});

	const body = parsed.body as JsonRpcRequest | JsonRpcRequest[];

	if (Array.isArray(body)) {
		const responses = (
			await Promise.all(body.map((entry) => handleMessage(entry, caller)))
		).filter(Boolean);
		// An all-notification batch gets no body, per JSON-RPC.
		if (responses.length === 0) {
			res.writeHead(202);
			res.end();
			return;
		}
		sendJson(res, 200, responses);
		return;
	}

	const response = await handleMessage(body ?? {}, caller);
	if (!response) {
		res.writeHead(202);
		res.end();
		return;
	}
	sendJson(res, 200, response);
}
