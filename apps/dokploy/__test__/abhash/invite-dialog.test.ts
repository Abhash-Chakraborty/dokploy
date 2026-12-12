import { describe, expect, it } from "vitest";
import {
	accessSummary,
	buildInviteResult,
	expiryLabel,
	inviteLink,
	roleLabel,
	shouldShowEmailNote,
} from "~/components/abhash/invites/invite-result";

const now = new Date("2026-12-12T10:00:00Z");
const hours = (n: number) => new Date(now.getTime() + n * 3_600_000);

describe("invite link", () => {
	it("builds the sign-up link from the origin and token", () => {
		expect(inviteLink("https://dokploy.example.com", "inv_1")).toBe(
			"https://dokploy.example.com/invitation?token=inv_1",
		);
	});

	it("drops a trailing slash and encodes the token", () => {
		expect(inviteLink("https://d.example.com/", "a b")).toBe(
			"https://d.example.com/invitation?token=a%20b",
		);
	});
});

describe("expiry label", () => {
	it("counts days for the default 48 hour invite", () => {
		expect(expiryLabel(hours(48), now)).toEqual({
			label: "Expires in 2 days",
			expired: false,
		});
	});

	it("counts hours under two days", () => {
		expect(expiryLabel(hours(26), now).label).toBe("Expires in 26 hours");
		expect(expiryLabel(hours(1), now).label).toBe("Expires in 1 hour");
	});

	it("counts minutes in the last hour", () => {
		expect(expiryLabel(new Date(now.getTime() + 90_000), now).label).toBe(
			"Expires in 1 minute",
		);
	});

	it("marks past invites expired and accepts strings", () => {
		expect(expiryLabel(hours(-1).toISOString(), now)).toEqual({
			label: "Expired",
			expired: true,
		});
	});
});

describe("access summary", () => {
	const access = {
		role: "deployer",
		scopes: [
			{ type: "project" as const, id: "p1" },
			{ type: "environment" as const, id: "e1" },
		],
	};

	it("is empty without access", () => {
		expect(accessSummary(null)).toEqual([]);
		expect(accessSummary({ role: "viewer", scopes: [] })).toEqual([]);
	});

	it("names the role and each scope", () => {
		expect(
			accessSummary(access, {
				role: (r) => (r === "deployer" ? "Deployer" : undefined),
				scope: (type, id) =>
					(
						({
							"project:p1": "Shop",
							"environment:e1": "Blog / staging",
						}) as Record<string, string>
					)[`${type}:${id}`],
			}),
		).toEqual(["Deployer on Shop", "Deployer on Blog / staging"]);
	});

	it("falls back to generic words when names are not loaded", () => {
		expect(accessSummary(access)).toEqual([
			"deployer on a project",
			"deployer on an environment",
		]);
	});
});

describe("email note", () => {
	it("shows only when nothing can send the invite", () => {
		expect(
			shouldShowEmailNote({
				isCloud: false,
				emailProviderCount: 0,
				emailSent: false,
			}),
		).toBe(true);
		expect(
			shouldShowEmailNote({
				isCloud: false,
				emailProviderCount: 1,
				emailSent: false,
			}),
		).toBe(false);
		expect(
			shouldShowEmailNote({
				isCloud: true,
				emailProviderCount: 0,
				emailSent: false,
			}),
		).toBe(false);
		expect(
			shouldShowEmailNote({
				isCloud: false,
				emailProviderCount: 0,
				emailSent: true,
			}),
		).toBe(false);
	});
});

describe("invite result", () => {
	it("puts the dialog data together", () => {
		expect(roleLabel("admin")).toBe("Admin");
		expect(roleLabel("support-team")).toBe("support-team");
		expect(
			buildInviteResult(
				{
					id: "tok",
					email: "sam@example.com",
					role: "member",
					expiresAt: hours(48),
					access: { role: "viewer", scopes: [{ type: "project", id: "p1" }] },
				},
				{
					origin: "https://d.example.com",
					isCloud: false,
					emailProviderCount: 0,
					emailSent: false,
					now,
					roleName: () => "Viewer",
					scopeName: () => "Shop",
				},
			),
		).toEqual({
			link: "https://d.example.com/invitation?token=tok",
			email: "sam@example.com",
			roleLabel: "Member",
			expiry: { label: "Expires in 2 days", expired: false },
			access: ["Viewer on Shop"],
			showEmailNote: true,
		});
	});
});
