import {
	abhashScimUsers,
	buildUserPatch,
	parseUserFilter,
} from "@dokploy/server/services/abhash/scim/users-plugin";
import type { User } from "better-auth";
import { describe, expect, it, vi } from "vitest";

vi.mock("@dokploy/server/db", () => ({ db: {} }));

const user = {
	id: "u1",
	email: "ada@example.com",
	name: "Ada Lovelace",
	emailVerified: true,
	createdAt: new Date(0),
	updatedAt: new Date(0),
} as User;

describe("SCIM user PATCH", () => {
	it("maps active:false to banned", () => {
		expect(
			buildUserPatch(user, [{ op: "replace", path: "active", value: false }]),
		).toEqual({ user: { banned: true }, account: {} });
	});

	it("reads a path-less replace with nested values", () => {
		expect(
			buildUserPatch(user, [
				{
					op: "replace",
					value: { active: "false", name: { givenName: "Grace" } },
				},
			]).user,
		).toEqual({ banned: true, name: "Grace Lovelace" });
	});

	it("lowercases userName into email and moves externalId to the account", () => {
		expect(
			buildUserPatch(user, [
				{ op: "replace", path: "userName", value: "Ada@Example.org" },
				{ op: "add", path: "externalId", value: "ext-1" },
			]),
		).toEqual({
			user: { email: "ada@example.org" },
			account: { accountId: "ext-1" },
		});
	});

	it("skips an add that changes nothing and ignores removes", () => {
		expect(
			buildUserPatch(user, [
				{ op: "add", path: "name.formatted", value: "Ada Lovelace" },
				{ op: "remove", path: "active", value: undefined },
			]),
		).toEqual({ user: {}, account: {} });
	});
});

describe("SCIM user filter", () => {
	it("supports userName eq, case-insensitively", () => {
		expect(parseUserFilter('userName eq "Ada@Example.com"')).toEqual([
			{ field: "email", value: "ada@example.com", operator: "eq" },
		]);
	});

	it("returns no filter when none is given", () => {
		expect(parseUserFilter(undefined)).toEqual([]);
	});

	it.each(['userName co "ada"', 'emails eq "ada@example.com"', "not a filter"])(
		"rejects %s",
		(filter) => {
			expect(() => parseUserFilter(filter)).toThrow();
		},
	);
});

describe("SCIM users plugin", () => {
	it("serves the Users and discovery endpoints without token management", () => {
		const paths = Object.values(abhashScimUsers().endpoints).map(
			(endpoint) => endpoint.path,
		);
		expect(new Set(paths)).toEqual(
			new Set([
				"/scim/v2/Users",
				"/scim/v2/Users/:userId",
				"/scim/v2/ServiceProviderConfig",
				"/scim/v2/Schemas",
				"/scim/v2/Schemas/:schemaId",
				"/scim/v2/ResourceTypes",
				"/scim/v2/ResourceTypes/:resourceTypeId",
			]),
		);
	});
});
