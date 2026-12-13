import type { abhashMemberExternal } from "../../../db/schema";
import type { Binding } from "../rbac/scope";

type ExternalRow = typeof abhashMemberExternal.$inferSelect;

export const hasEnded = (
	row: Pick<ExternalRow, "expiresAt" | "endedAt">,
	now = new Date(),
) => !!row.endedAt || (!!row.expiresAt && row.expiresAt <= now);

/** An external member is never an owner or admin, whatever the member row says. */
export const clampExternalRole = (role: string) =>
	role === "owner" || role === "admin" ? "member" : role;

/**
 * Organization-wide bindings (their own or a team's) would reach every
 * project; an external member only keeps what was granted on a project,
 * environment or single resource.
 */
export const clampExternalBindings = (bindings: Binding[]) =>
	bindings.filter((b) => b.scopeType !== "organization");
