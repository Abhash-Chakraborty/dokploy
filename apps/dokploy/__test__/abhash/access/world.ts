import type {
	Binding,
	ScopeRef,
} from "@dokploy/server/services/abhash/rbac/scope";

/**
 * A small organization for access tests:
 *   p1 / e1 (s1, s2), p1 / e2 (s3), p2 / e3 (s4)
 */
export const TOPOLOGY = {
	services: { s1: "e1", s2: "e1", s3: "e2", s4: "e3" } as Record<
		string,
		string
	>,
	environments: { e1: "p1", e2: "p1", e3: "p2" } as Record<string, string>,
};

export const chainFor = (ref: ScopeRef): ScopeRef[] => {
	const org: ScopeRef = { type: "organization", id: "" };
	if (ref.type === "service") {
		const env = TOPOLOGY.services[ref.id];
		if (!env) return [ref, org];
		return [
			ref,
			{ type: "environment", id: env },
			{ type: "project", id: TOPOLOGY.environments[env]! },
			org,
		];
	}
	if (ref.type === "environment") {
		const project = TOPOLOGY.environments[ref.id];
		return project ? [ref, { type: "project", id: project }, org] : [ref, org];
	}
	if (ref.type === "organization") return [ref];
	return [ref, org];
};

export const binding = (
	role: string,
	scopeType: Binding["scopeType"],
	scopeId: string,
	extra: Partial<Binding> = {},
): Binding => ({
	role,
	scopeType,
	scopeId,
	inherit: true,
	subjectType: "user",
	subjectId: "user-1",
	...extra,
});

export const memberRow = (
	role: string,
	extra: Record<string, unknown> = {},
) => ({
	id: "member-1",
	userId: "user-1",
	organizationId: "org-1",
	role,
	createdAt: new Date(),
	accessedProjects: [] as string[],
	accessedEnvironments: [] as string[],
	accessedServices: [] as string[],
	accessedServers: [] as string[],
	accessedGitProviders: [] as string[],
	canCreateProjects: false,
	canDeleteProjects: false,
	canCreateServices: false,
	canDeleteServices: false,
	canCreateEnvironments: false,
	canDeleteEnvironments: false,
	canAccessToTraefikFiles: false,
	canAccessToDocker: false,
	canAccessToAPI: false,
	canAccessToSSHKeys: false,
	canAccessToGitProviders: false,
	user: { id: "user-1", email: "dev@example.test", banned: false },
	...extra,
});
