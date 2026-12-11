import {
	mayBuildElsewhere,
	type RegistryChoice,
	registryFallback,
} from "@dokploy/server/services/abhash/builds/default-registry";
import { chooseBuildTarget } from "@dokploy/server/services/abhash/builds/placement";
import { describe, expect, it } from "vitest";

const app = (over: Partial<RegistryChoice> = {}): RegistryChoice => ({
	sourceType: "github",
	serverId: "deploy-1",
	buildServerId: "build-1",
	buildPlacement: null,
	registryId: null,
	buildRegistryId: null,
	rollbackRegistryId: null,
	rollbackActive: false,
	...over,
});

describe("default registry fallback", () => {
	it("fills the build registry when the build runs on another server", () => {
		expect(registryFallback(app(), "ghcr")).toEqual({
			buildRegistryId: "ghcr",
			rollbackRegistryId: null,
		});
	});

	it("keeps the app's own registries", () => {
		expect(
			registryFallback(
				app({
					buildRegistryId: "own",
					rollbackRegistryId: "own-rb",
					rollbackActive: true,
				}),
				"ghcr",
			),
		).toEqual({ buildRegistryId: "own", rollbackRegistryId: "own-rb" });
	});

	it("leaves a swarm registry alone instead of adding a second push", () => {
		expect(
			registryFallback(app({ registryId: "swarm" }), "ghcr").buildRegistryId,
		).toBeNull();
	});

	it("doesn't push builds that run where they deploy", () => {
		const local = app({ buildServerId: null });
		expect(registryFallback(local, "ghcr").buildRegistryId).toBeNull();
		expect(
			registryFallback(app({ buildServerId: "deploy-1" }), "ghcr")
				.buildRegistryId,
		).toBeNull();
	});

	it("uses the default for rollbacks only when they are on", () => {
		expect(
			registryFallback(app({ rollbackActive: true }), "ghcr")
				.rollbackRegistryId,
		).toBe("ghcr");
		expect(
			registryFallback(app({ rollbackActive: false }), "ghcr")
				.rollbackRegistryId,
		).toBeNull();
	});

	it("changes nothing without a default", () => {
		expect(registryFallback(app({ rollbackActive: true }), null)).toEqual({
			buildRegistryId: null,
			rollbackRegistryId: null,
		});
	});

	it("knows which apps may build elsewhere", () => {
		expect(mayBuildElsewhere(app({ buildPlacement: "auto" }))).toBe(true);
		expect(
			mayBuildElsewhere(
				app({ buildPlacement: "host", serverId: null, buildServerId: null }),
			),
		).toBe(false);
		expect(mayBuildElsewhere(app({ buildPlacement: "host" }))).toBe(true);
		expect(mayBuildElsewhere(app({ sourceType: "docker" }))).toBe(false);
		expect(mayBuildElsewhere(app({ sourceType: "drop" }))).toBe(false);
	});
});

describe("build placement with a default registry", () => {
	const placeable = {
		serverId: "deploy-1",
		buildServerId: null,
		buildPlacement: "host" as const,
		sourceType: "github",
		organizationId: "org-1",
	};

	it("builds where it deploys when there is no registry at all", async () => {
		expect(await chooseBuildTarget(placeable)).toMatchObject({
			target: "deploy-1",
		});
	});

	it("builds on the host once a default registry exists", async () => {
		expect(
			await chooseBuildTarget({ ...placeable, defaultRegistryId: "ghcr" }),
		).toMatchObject({ target: "__local__" });
	});
});
