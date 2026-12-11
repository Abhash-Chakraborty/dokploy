import { parse } from "dotenv";
import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { abhashOrgVariables } from "../../../db/schema";

export const ORGANIZATION_REF_REGEX = /\$\{\{organization\.([^}]+?)\}\}/g;

export const getOrganizationVariables = async (
	organizationId: string,
): Promise<string> => {
	const row = await db.query.abhashOrgVariables.findFirst({
		where: eq(abhashOrgVariables.organizationId, organizationId),
	});
	return row?.env ?? "";
};

export const setOrganizationVariables = async (
	organizationId: string,
	env: string,
	userId: string | null,
): Promise<void> => {
	await db
		.insert(abhashOrgVariables)
		.values({ organizationId, env, updatedBy: userId })
		.onConflictDoUpdate({
			target: abhashOrgVariables.organizationId,
			set: { env, updatedBy: userId, updatedAt: new Date() },
		});
};

/** Replaces ${{organization.KEY}} with the organization's shared variables. */
export const resolveOrganizationRefs = async (
	text: string | null | undefined,
	scope?: { organizationId: string },
): Promise<string | null> => {
	if (!text) return text ?? null;
	if (!text.includes("${{organization.")) return text;
	if (!scope) {
		throw new Error(
			"Organization variables (${{organization.*}}) are not supported here",
		);
	}
	const vars = parse(await getOrganizationVariables(scope.organizationId));
	return text.replace(ORGANIZATION_REF_REGEX, (_m, key: string) => {
		const value = vars[key];
		if (value === undefined) {
			throw new Error(`Invalid organization variable: organization.${key}`);
		}
		return value;
	});
};

export type VariableSource =
	| "service"
	| "environment"
	| "project"
	| "organization"
	| "vault"
	| "provider";

export type ExplainedVariable = {
	key: string;
	/** The final value, with every secret part replaced by MASK. */
	value: string;
	source: VariableSource;
	/** The references followed to build the value, outermost first. */
	via: string[];
	secret: boolean;
	error?: string;
};

export const MASK = "••••••••";

const SENSITIVE_NAME =
	/(PASSWORD|PASSWD|SECRET|TOKEN|PRIVATE|CREDENTIAL|API_?KEY|ACCESS_?KEY|_KEY$|^KEY$|DSN$|DATABASE_URL)/i;

export const looksSensitive = (key: string) => SENSITIVE_NAME.test(key);

type Layer = "service" | "environment" | "project" | "organization";

type Piece = {
	text: string;
	secret: boolean;
	via: string[];
	source: VariableSource | null;
	error?: string;
};

const REF = /\$\{\{([^}]+)\}\}/g;

/**
 * Explains where each of a service's variables gets its value, following
 * the same rules as a deploy: organization, vault and provider references
 * resolve in every layer; project and environment references, and
 * references to the service's own variables, only in the service's.
 * Nothing is fetched: vault and provider values are shown masked.
 */
export const explainVariables = (layers: {
	service: string;
	environment?: string | null;
	project?: string | null;
	organization?: string | null;
}): ExplainedVariable[] => {
	const vars: Record<Layer, Record<string, string>> = {
		service: parse(layers.service ?? ""),
		environment: parse(layers.environment ?? ""),
		project: parse(layers.project ?? ""),
		organization: parse(layers.organization ?? ""),
	};

	const expand = (value: string, layer: Layer, depth: number): Piece => {
		const pieces: Piece[] = [];
		let last = 0;
		let refs = 0;
		let onlyRef = false;
		for (const match of value.matchAll(REF)) {
			refs++;
			const start = match.index ?? 0;
			if (start > last) {
				pieces.push({
					text: value.slice(last, start),
					secret: false,
					via: [],
					source: null,
				});
			}
			last = start + match[0].length;
			onlyRef = start === 0 && last === value.length;
			pieces.push(follow(match[1] as string, layer, depth));
		}
		if (last < value.length) {
			pieces.push({
				text: value.slice(last),
				secret: false,
				via: [],
				source: null,
			});
		}
		const single = refs === 1 && onlyRef ? pieces[0] : undefined;
		return {
			text: pieces.map((p) => p.text).join(""),
			secret: pieces.some((p) => p.secret),
			via: pieces.flatMap((p) => p.via),
			source: single?.source ?? null,
			error: pieces.find((p) => p.error)?.error,
		};
	};

	const fromLayer = (
		target: Layer,
		key: string,
		label: string,
		depth: number,
	): Piece => {
		const raw = vars[target][key];
		if (raw === undefined) {
			return {
				text: "",
				secret: false,
				via: [label],
				source: target,
				error: `${label} is not defined`,
			};
		}
		if (depth > 4) {
			return {
				text: raw,
				secret: false,
				via: [label],
				source: target,
				error: "References nest too deeply",
			};
		}
		const inner = expand(raw, target, depth + 1);
		const secret = inner.secret || looksSensitive(key);
		return {
			text: looksSensitive(key) ? MASK : inner.text,
			secret,
			via: [label, ...inner.via],
			source: inner.source ?? target,
			error: inner.error,
		};
	};

	const follow = (ref: string, layer: Layer, depth: number): Piece => {
		const dot = ref.indexOf(".");
		const prefix = dot > 0 ? ref.slice(0, dot) : "";
		const rest = dot > 0 ? ref.slice(dot + 1) : ref;
		if (prefix === "secret") {
			return { text: MASK, secret: true, via: [ref], source: "vault" };
		}
		if (prefix === "vault") {
			return { text: MASK, secret: true, via: [ref], source: "provider" };
		}
		if (prefix === "organization") {
			return fromLayer("organization", rest, ref, depth);
		}
		if (layer !== "service") {
			// Left as written by a deploy; only service variables resolve these.
			return { text: `\${{${ref}}}`, secret: false, via: [], source: null };
		}
		if (prefix === "project") return fromLayer("project", rest, ref, depth);
		if (prefix === "environment") {
			return fromLayer("environment", rest, ref, depth);
		}
		return fromLayer("service", ref, ref, depth);
	};

	return Object.entries(vars.service).map(([key, raw]) => {
		const result = expand(raw, "service", 0);
		const sensitive = looksSensitive(key);
		return {
			key,
			value: sensitive ? MASK : result.text,
			source: result.source ?? "service",
			via: result.via,
			secret: result.secret || sensitive,
			...(result.error ? { error: result.error } : {}),
		};
	});
};
