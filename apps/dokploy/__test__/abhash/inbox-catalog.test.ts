import { existsSync } from "node:fs";
import { join } from "node:path";
import { NOTIFY_EVENTS } from "@dokploy/server/services/abhash/notifications/catalog";
import { describe, expect, it } from "vitest";
import { devopsAreaOfError } from "~/lib/devops-access";

const routes = join(__dirname, "../../src/routes");

describe("inbox links in the notification catalog", () => {
	it("open a page that exists", () => {
		for (const event of NOTIFY_EVENTS) {
			if (!("inbox" in event)) continue;
			const path = event.inbox.link.replace(/\?.*$/, "");
			expect(
				existsSync(join(routes, `${path}.tsx`)) ||
					existsSync(join(routes, path, "index.tsx")),
				`${event.key} links to ${path}`,
			).toBe(true);
		}
	});

	it("leave routine successes out of the inbox", () => {
		const inInbox = NOTIFY_EVENTS.filter((e) => "inbox" in e).map((e) => e.key);
		expect(inInbox).not.toContain("appDeploy");
		expect(inInbox).not.toContain("userLogin");
		expect(inInbox).not.toContain("dockerCleanup");
	});
});

describe("the dashboard reading a DevOps refusal", () => {
	it("finds the area the API named", () => {
		expect(devopsAreaOfError({ data: { devopsArea: "shell" } })).toBe("shell");
	});

	it("ignores other errors and unknown areas", () => {
		expect(devopsAreaOfError({ data: { devopsArea: null } })).toBe(null);
		expect(devopsAreaOfError({ data: { devopsArea: "root" } })).toBe(null);
		expect(devopsAreaOfError(new Error("x"))).toBe(null);
	});
});
