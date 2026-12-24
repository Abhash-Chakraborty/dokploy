import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "../../db";
import { abhashAgent, auditLog, user } from "../../db/schema";

export type AuditActor = {
	kind: "user" | "agent" | "apiKey" | "system";
	/** What to call them: a person's name, an agent's name, "Dokploy". */
	name: string;
	email: string | null;
	/** The person an agent belongs to. */
	owner: { name: string; email: string } | null;
	/** Name of the API key a person's action came through. */
	keyName: string | null;
};

type Person = {
	id: string;
	email: string;
	firstName: string;
	lastName: string;
};

type AgentRow = { userId: string; name: string; createdBy: string | null };

type AuditRow = {
	userId: string | null;
	userEmail: string;
	metadata: string | null;
};

const AGENT_DOMAIN = "@agents.invalid";

const nameOf = (person: Person) =>
	`${person.firstName} ${person.lastName}`.trim() || person.email;

const readMetadata = (metadata: string | null): Record<string, unknown> => {
	if (!metadata) return {};
	try {
		const parsed: unknown = JSON.parse(metadata);
		return parsed && typeof parsed === "object"
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
};

const text = (value: unknown) =>
	typeof value === "string" && value ? value : null;

export const describeActor = (
	row: AuditRow,
	people: Map<string, Person>,
	agents: Map<string, AgentRow>,
): AuditActor => {
	const metadata = readMetadata(row.metadata);
	const agent = row.userId ? agents.get(row.userId) : undefined;
	if (
		agent ||
		metadata.actorType === "agent" ||
		row.userEmail.endsWith(AGENT_DOMAIN)
	) {
		const owner = agent?.createdBy ? people.get(agent.createdBy) : undefined;
		return {
			kind: "agent",
			name: agent?.name ?? text(metadata.actorName) ?? "Deleted agent",
			email: null,
			owner: owner ? { name: nameOf(owner), email: owner.email } : null,
			keyName: null,
		};
	}
	if (!row.userId && row.userEmail === "system") {
		return {
			kind: "system",
			name: "Dokploy",
			email: null,
			owner: null,
			keyName: null,
		};
	}
	const person = row.userId ? people.get(row.userId) : undefined;
	return {
		kind: metadata.actorType === "apiKey" ? "apiKey" : "user",
		name: person ? nameOf(person) : row.userEmail,
		email: person?.email ?? row.userEmail,
		owner: null,
		keyName:
			metadata.actorType === "apiKey"
				? (text(metadata.actorName) ?? "unnamed key")
				: null,
	};
};

const loadActors = async (organizationId: string, userIds: string[]) => {
	const agents = userIds.length
		? await db
				.select({
					userId: abhashAgent.userId,
					name: abhashAgent.name,
					createdBy: abhashAgent.createdBy,
				})
				.from(abhashAgent)
				.where(
					and(
						eq(abhashAgent.organizationId, organizationId),
						inArray(abhashAgent.userId, userIds),
					),
				)
		: [];
	const ids = [
		...new Set([
			...userIds,
			...agents.flatMap((agent) => (agent.createdBy ? [agent.createdBy] : [])),
		]),
	];
	const people = ids.length
		? await db
				.select({
					id: user.id,
					email: user.email,
					firstName: user.firstName,
					lastName: user.lastName,
				})
				.from(user)
				.where(inArray(user.id, ids))
		: [];
	return {
		agents: new Map(agents.map((agent) => [agent.userId, agent])),
		people: new Map(people.map((person) => [person.id, person])),
	};
};

/** Adds who acted, with an agent's owner, to audit log rows. */
export const withActors = async <T extends AuditRow>(
	organizationId: string,
	rows: T[],
): Promise<(T & { actor: AuditActor })[]> => {
	const userIds = [
		...new Set(rows.flatMap((row) => (row.userId ? [row.userId] : []))),
	];
	const { people, agents } = await loadActors(organizationId, userIds);
	return rows.map((row) => ({
		...row,
		actor: describeActor(row, people, agents),
	}));
};

/** Everyone who appears in the audit log, busiest first. */
export const listAuditActors = async (organizationId: string) => {
	const rows = await db
		.select({
			userId: auditLog.userId,
			userEmail: sql<string>`max(${auditLog.userEmail})`,
			count: sql<number>`count(*)::int`,
		})
		.from(auditLog)
		.where(
			and(
				eq(auditLog.organizationId, organizationId),
				isNotNull(auditLog.userId),
			),
		)
		.groupBy(auditLog.userId)
		.orderBy(sql`count(*) desc`)
		.limit(200);
	const described = await withActors(
		organizationId,
		rows.map((row) => ({ ...row, metadata: null })),
	);
	return described.map(({ userId, count, actor }) => ({
		userId: userId as string,
		count,
		actor,
	}));
};
