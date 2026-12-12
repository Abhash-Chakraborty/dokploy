import { and, desc, eq } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashMeshPolicyVersion,
	DEFAULT_MESH_SETTINGS,
	type MeshPolicySource,
} from "../../../db/schema";
import { parseHujson } from "./hujson";
import { checkNetworkEdit, type NetworkJson } from "./netbird-network";
import { checkTailnetEdit, contentHash, type TsPolicy } from "./policy-guard";
import { clientFor, type ProviderRow } from "./service";
import type { MeshProvider, PolicyDocument } from "./types";

export type DiffLine = {
	kind: "same" | "add" | "del";
	text: string;
	/** Line number in the old text (same, del) or the new one (add). */
	line: number;
};

/**
 * A line diff: common head and tail trimmed, then an LCS over the middle.
 * Past a size cap the middle is shown as replaced, which is still correct.
 */
export const diffLines = (before: string, after: string): DiffLine[] => {
	const a = before.split("\n");
	const b = after.split("\n");
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) head++;
	let tail = 0;
	while (
		tail < a.length - head &&
		tail < b.length - head &&
		a[a.length - 1 - tail] === b[b.length - 1 - tail]
	)
		tail++;
	const midA = a.slice(head, a.length - tail);
	const midB = b.slice(head, b.length - tail);
	const out: DiffLine[] = a
		.slice(0, head)
		.map((text, index) => ({ kind: "same", text, line: index + 1 }));
	if (midA.length * midB.length > 4_000_000) {
		midA.forEach((text, index) => {
			out.push({ kind: "del", text, line: head + index + 1 });
		});
		midB.forEach((text, index) => {
			out.push({ kind: "add", text, line: head + index + 1 });
		});
	} else {
		const rows = midA.length + 1;
		const cols = midB.length + 1;
		const table = new Uint32Array(rows * cols);
		for (let i = midA.length - 1; i >= 0; i--) {
			for (let j = midB.length - 1; j >= 0; j--) {
				table[i * cols + j] =
					midA[i] === midB[j]
						? (table[(i + 1) * cols + j + 1] ?? 0) + 1
						: Math.max(
								table[(i + 1) * cols + j] ?? 0,
								table[i * cols + j + 1] ?? 0,
							);
			}
		}
		let i = 0;
		let j = 0;
		while (i < midA.length || j < midB.length) {
			if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
				out.push({ kind: "same", text: midA[i] as string, line: head + i + 1 });
				i++;
				j++;
			} else if (
				j < midB.length &&
				(i >= midA.length ||
					(table[i * cols + j + 1] ?? 0) >= (table[(i + 1) * cols + j] ?? 0))
			) {
				out.push({ kind: "add", text: midB[j] as string, line: head + j + 1 });
				j++;
			} else {
				out.push({ kind: "del", text: midA[i] as string, line: head + i + 1 });
				i++;
			}
		}
	}
	a.slice(a.length - tail).forEach((text, index) => {
		out.push({ kind: "same", text, line: a.length - tail + index + 1 });
	});
	return out;
};

const settingsOf = (row: ProviderRow) => ({
	...DEFAULT_MESH_SETTINGS,
	...row.settings,
});

/** Edits to Dokploy's own entries, and anything that locks Dokploy out. */
export const guardPolicyEdit = (
	row: ProviderRow,
	format: PolicyDocument["format"],
	before: string,
	after: string,
): string[] => {
	const { groupPrefix, sshPort } = settingsOf(row);
	const prefix = groupPrefix || "dokploy";
	try {
		if (format === "network-json") {
			return checkNetworkEdit(
				prefix,
				sshPort,
				JSON.parse(before) as NetworkJson,
				JSON.parse(after) as NetworkJson,
			);
		}
		return checkTailnetEdit(
			prefix,
			sshPort,
			parseHujson<TsPolicy>(before || "{}") ?? {},
			parseHujson<TsPolicy>(after || "{}") ?? {},
		);
	} catch (error) {
		return [error instanceof Error ? error.message : String(error)];
	}
};

const requirePolicy = (client: MeshProvider) => {
	if (!client.readPolicy || !client.writePolicy) {
		throw new Error("This provider has no policy file Dokploy can edit");
	}
	return client as MeshProvider &
		Required<Pick<MeshProvider, "readPolicy" | "writePolicy">>;
};

export const readPolicyDocument = async (row: ProviderRow) =>
	requirePolicy(await clientFor(row)).readPolicy();

export type PolicyPreview = {
	/** Blocking problems: syntax, references, Dokploy's entries, lockout. */
	problems: string[];
	/** API calls (NetBird) that an apply would make. */
	changes: string[];
	diff: DiffLine[];
	/** The provider's copy moved since `version` was read. */
	stale: boolean;
	current: PolicyDocument;
};

export const previewPolicy = async (
	row: ProviderRow,
	content: string,
	version: string,
): Promise<PolicyPreview> => {
	const client = requirePolicy(await clientFor(row));
	const current = await client.readPolicy();
	const problems: string[] = [];
	if (current.readOnly) problems.push(current.readOnly);
	if (current.format === "hujson") {
		try {
			parseHujson(content);
		} catch (error) {
			problems.push(error instanceof Error ? error.message : String(error));
		}
	}
	if (problems.length === 0) {
		problems.push(
			...guardPolicyEdit(row, current.format, current.content, content),
		);
	}
	let changes: string[] = [];
	if (problems.length === 0 && client.planPolicy) {
		const plan = await client.planPolicy(content);
		changes = plan.changes;
		problems.push(...plan.problems);
	} else if (problems.length === 0 && client.validatePolicy) {
		problems.push(...(await client.validatePolicy(content)));
	}
	return {
		problems: [...new Set(problems)],
		changes,
		diff: diffLines(current.content, content),
		stale: !!version && version !== current.version,
		current,
	};
};

export const latestVersion = (providerId: string) =>
	db.query.abhashMeshPolicyVersion.findFirst({
		where: eq(abhashMeshPolicyVersion.providerId, providerId),
		orderBy: [desc(abhashMeshPolicyVersion.createdAt)],
	});

/** Records a version unless it matches the newest one already stored. */
export const recordPolicyVersion = async (input: {
	providerId: string;
	content: string;
	source: MeshPolicySource;
	etag?: string | null;
	actor?: string | null;
	note?: string | null;
}) => {
	const hash = contentHash(input.content);
	const latest = await latestVersion(input.providerId);
	if (latest?.hash === hash) return null;
	const [row] = await db
		.insert(abhashMeshPolicyVersion)
		.values({
			providerId: input.providerId,
			content: input.content,
			hash,
			etag: input.etag ?? null,
			source: input.source,
			actor: input.actor ?? null,
			note: input.note ?? null,
		})
		.returning();
	return row ?? null;
};

export const listPolicyVersions = (providerId: string, limit = 100) =>
	db.query.abhashMeshPolicyVersion.findMany({
		where: eq(abhashMeshPolicyVersion.providerId, providerId),
		orderBy: [desc(abhashMeshPolicyVersion.createdAt)],
		columns: { content: false },
		limit,
	});

export const findPolicyVersion = async (providerId: string, id: string) => {
	const row = await db.query.abhashMeshPolicyVersion.findFirst({
		where: and(
			eq(abhashMeshPolicyVersion.providerId, providerId),
			eq(abhashMeshPolicyVersion.id, id),
		),
	});
	if (!row) throw new Error("Version not found");
	return row;
};

export class PolicyRejected extends Error {
	constructor(
		public readonly problems: string[],
		public readonly stale = false,
	) {
		super(
			stale
				? "Someone changed the policy since you opened it: reload it or look at their change first"
				: problems.join("\n"),
		);
		this.name = "PolicyRejected";
	}
}

/**
 * Validates, checks the version and writes. Every apply is recorded, the
 * provider's copy first if it changed outside Dokploy, so history shows it.
 */
export const applyPolicy = async (
	row: ProviderRow,
	input: {
		content: string;
		version: string;
		source: MeshPolicySource;
		actor?: string | null;
		note?: string | null;
	},
) => {
	const preview = await previewPolicy(row, input.content, input.version);
	if (preview.stale) throw new PolicyRejected([], true);
	if (preview.problems.length) throw new PolicyRejected(preview.problems);
	await recordPolicyVersion({
		providerId: row.id,
		content: preview.current.content,
		source: "provider",
		etag: preview.current.version,
		note: "As found before an apply",
	});
	const client = requirePolicy(await clientFor(row));
	const written = await client.writePolicy(input.content, input.version);
	const after = await client.readPolicy();
	const version = await recordPolicyVersion({
		providerId: row.id,
		content: after.content,
		source: input.source,
		etag: written.version || after.version,
		actor: input.actor,
		note: input.note,
	});
	return {
		version: after.version,
		recorded: version,
		changes: preview.changes,
	};
};
