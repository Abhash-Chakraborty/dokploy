/**
 * Groups containers by the application they belong to. Pure, so the browser
 * can import it too: the Docker page groups its list with it, and the adopt
 * page groups compose projects with it on the server.
 */

export const COMPOSE_PROJECT_LABEL = "com.docker.compose.project";
export const STACK_NAMESPACE_LABEL = "com.docker.stack.namespace";
export const SWARM_SERVICE_LABEL = "com.docker.swarm.service.name";

export type AppGroupKind = "compose" | "stack" | "service";

export type AppLabels = {
	composeProject?: string | null;
	stackNamespace?: string | null;
	swarmService?: string | null;
};

export type AppGroupKey = { key: string; kind: AppGroupKind };

/**
 * The application a container belongs to, or null for a standalone one.
 * A compose project wins over a stack, and a stack over its services: a stack
 * service is named `<stack>_<service>`, so grouping by service would split it.
 * Dokploy runs applications and databases as Swarm services named after the
 * app, so the service name is the Dokploy app name.
 */
export const appGroupOf = (labels: AppLabels): AppGroupKey | null => {
	const compose = labels.composeProject?.trim();
	if (compose) return { key: compose, kind: "compose" };
	const stack = labels.stackNamespace?.trim();
	if (stack) return { key: stack, kind: "stack" };
	const service = labels.swarmService?.trim();
	if (service) return { key: service, kind: "service" };
	return null;
};

export const appLabelsFrom = (
	labels: Record<string, string> | null | undefined,
): AppLabels => ({
	composeProject: labels?.[COMPOSE_PROJECT_LABEL] ?? null,
	stackNamespace: labels?.[STACK_NAMESPACE_LABEL] ?? null,
	swarmService: labels?.[SWARM_SERVICE_LABEL] ?? null,
});

export type AppGroup<T> = {
	key: string;
	kind: AppGroupKind;
	items: T[];
};

/**
 * Buckets items by `groupOf`, keeping their order inside each bucket. Groups
 * come back sorted by key; items without a group go to `rest`.
 */
export const groupByApp = <T>(
	items: readonly T[],
	groupOf: (item: T) => AppGroupKey | null,
): { groups: AppGroup<T>[]; rest: T[] } => {
	const byKey = new Map<string, AppGroup<T>>();
	const rest: T[] = [];
	for (const item of items) {
		const group = groupOf(item);
		if (!group) {
			rest.push(item);
			continue;
		}
		// The same name as a compose project and a service is one app to a reader.
		const existing = byKey.get(group.key);
		if (existing) existing.items.push(item);
		else byKey.set(group.key, { ...group, items: [item] });
	}
	const groups = [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
	return { groups, rest };
};
