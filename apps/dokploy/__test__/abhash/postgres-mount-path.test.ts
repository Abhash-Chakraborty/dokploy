import { getMountPath } from "@dokploy/server/services/postgres";
import { postgresMajorOf } from "@dokploy/server/utils/databases/mount-path";
import { describe, expect, it } from "vitest";

describe("getMountPath", () => {
	it("keeps the data path before PostgreSQL 18", () => {
		for (const image of [
			"postgres:16",
			"postgres:17-alpine",
			"postgis/postgis:17-3.5",
			"timescale/timescaledb:2.17.2-pg16",
			"pgvector/pgvector:pg17",
		]) {
			expect(getMountPath(image), image).toBe("/var/lib/postgresql/data");
		}
	});

	it("uses the versioned path from PostgreSQL 18 on", () => {
		expect(getMountPath("postgres:18")).toBe("/var/lib/postgresql/18/docker");
		expect(getMountPath("postgres:18.1-bookworm")).toBe(
			"/var/lib/postgresql/18/docker",
		);
		expect(getMountPath("registry.example.com:5000/library/postgres:18")).toBe(
			"/var/lib/postgresql/18/docker",
		);
	});

	it("reads the version from postgres-based images", () => {
		expect(getMountPath("postgis/postgis:18-3.6")).toBe(
			"/var/lib/postgresql/18/docker",
		);
		expect(getMountPath("postgis/postgis:18-3.6-alpine")).toBe(
			"/var/lib/postgresql/18/docker",
		);
		expect(getMountPath("timescale/timescaledb:2.22.0-pg18")).toBe(
			"/var/lib/postgresql/18/docker",
		);
		expect(getMountPath("pgvector/pgvector:0.8.1-pg18")).toBe(
			"/var/lib/postgresql/18/docker",
		);
	});

	it("falls back to the data path when the tag doesn't say", () => {
		for (const image of [
			"postgres",
			"postgres:latest",
			"bitnami/postgresql:18",
			"timescale/timescaledb-ha:pg18",
			"registry.example.com:5000/postgres",
			"postgres@sha256:abc",
		]) {
			expect(postgresMajorOf(image), image).toBeNull();
			expect(getMountPath(image), image).toBe("/var/lib/postgresql/data");
		}
	});
});
