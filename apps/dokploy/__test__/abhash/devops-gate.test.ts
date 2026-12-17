import {
	DEVOPS_RULES,
	devopsAreaOf,
} from "@dokploy/server/services/abhash/devops";
import { describe, expect, it } from "vitest";
import { appRouter } from "@/server/api/root";

const procedures = Object.keys(
	(appRouter as unknown as { _def: { procedures: Record<string, unknown> } })
		._def.procedures,
);

describe("DevOps areas", () => {
	it("name only procedures that exist", () => {
		const dangling = DEVOPS_RULES.filter(({ pattern }) =>
			pattern.endsWith("*")
				? !procedures.some((p) => p.startsWith(pattern.slice(0, -1)))
				: !procedures.includes(pattern),
		).map((rule) => rule.pattern);
		expect(dangling).toEqual([]);
	});

	it.each([
		["localTerminal.save", "mutation", "shell"],
		["hostAccess.runCommand", "mutation", "shell"],
		["fleet.run", "mutation", "shell"],
		["docker.readContainerFile", "query", "shell"],
		["dockerVolume.readVolumeFile", "query", "shell"],
		["secureNetwork.applyPolicy", "mutation", "network"],
		["firewall.saveRule", "mutation", "network"],
		["settings.updateTraefikConfig", "mutation", "network"],
		["settings.readTraefikEnv", "query", "network"],
		["server.create", "mutation", "platform"],
		["recovery.restore", "mutation", "platform"],
		["settings.cleanAll", "mutation", "platform"],
		["docker.removeContainer", "mutation", "platform"],
		["access.bindings.create", "mutation", "access"],
		["customRole.update", "mutation", "access"],
		["organization.updateMemberRole", "mutation", "access"],
		["vault.reveal", "mutation", "access"],
		["devops.decide", "mutation", "access"],
	] as const)("gates %s (%s) as %s", (path, type, area) => {
		expect(devopsAreaOf(path, type)).toBe(area);
	});

	it.each([
		["compose.deploy", "mutation"],
		["application.update", "mutation"],
		["project.create", "mutation"],
		["domain.create", "mutation"],
		["vault.create", "mutation"],
		["vault.setValue", "mutation"],
		["docker.restartContainer", "mutation"],
		["devops.request", "mutation"],
		["devops.unlock", "mutation"],
		["secureNetwork.compareVersions", "query"],
		["firewall.plan", "query"],
		["server.one", "query"],
		["settings.getTraefikPorts", "query"],
		["ansible.preview", "query"],
	] as const)("leaves %s (%s) to the normal checks", (path, type) => {
		expect(devopsAreaOf(path, type)).toBeNull();
	});
});
