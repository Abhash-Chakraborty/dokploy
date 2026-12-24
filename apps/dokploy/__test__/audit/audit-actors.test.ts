import { describeActor } from "@dokploy/server/services/abhash/audit-actors";
import { describe, expect, it } from "vitest";

const people = new Map([
	[
		"u1",
		{ id: "u1", email: "ada@example.com", firstName: "Ada", lastName: "L" },
	],
]);
const agents = new Map([
	["a1", { userId: "a1", name: "Deploy bot", createdBy: "u1" }],
]);
const describeRow = (
	userId: string | null,
	userEmail: string,
	metadata: object | null = null,
) =>
	describeActor(
		{
			userId,
			userEmail,
			metadata: metadata ? JSON.stringify(metadata) : null,
		},
		people,
		agents,
	);

describe("describeActor", () => {
	it("names an agent and the person it belongs to", () => {
		expect(describeRow("a1", "agent-x@agents.invalid")).toMatchObject({
			kind: "agent",
			name: "Deploy bot",
			owner: { name: "Ada L", email: "ada@example.com" },
		});
	});

	it("still knows a deleted agent from what was recorded", () => {
		expect(
			describeRow(null, "agent-x@agents.invalid", {
				actorType: "agent",
				actorName: "Old bot",
			}),
		).toMatchObject({ kind: "agent", name: "Old bot", owner: null });
	});

	it("tells a person's API key from the person", () => {
		expect(describeRow("u1", "ada@example.com")).toMatchObject({
			kind: "user",
			name: "Ada L",
			keyName: null,
		});
		expect(
			describeRow("u1", "ada@example.com", {
				actorType: "apiKey",
				actorName: "laptop",
			}),
		).toMatchObject({ kind: "apiKey", name: "Ada L", keyName: "laptop" });
	});

	it("falls back to the recorded address", () => {
		expect(describeRow(null, "system").name).toBe("Dokploy");
		expect(describeRow(null, "gone@example.com").name).toBe("gone@example.com");
	});
});
