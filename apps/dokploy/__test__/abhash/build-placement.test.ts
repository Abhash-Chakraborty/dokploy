import {
	buildNoteCommand,
	buildServerFor,
	busyScore,
	HOST_TARGET,
	holdReason,
	parsePressure,
} from "@dokploy/server/services/abhash/builds/placement";
import { describe, expect, it } from "vitest";

describe("build placement", () => {
	it("reads the pressure probe and ignores garbage", () => {
		expect(parsePressure("83 41 4 2.00\n")).toEqual({
			diskPercent: 83,
			memPercent: 41,
			loadPerCore: 0.5,
		});
		expect(parsePressure("df: /: No such file")).toBeNull();
	});

	it("holds only on a known full disk or memory", () => {
		expect(holdReason(null)).toBeNull();
		expect(
			holdReason({ diskPercent: 95, memPercent: 10, loadPerCore: 0 }),
		).toBe("Disk is 95% full");
		expect(
			holdReason({ diskPercent: 10, memPercent: 96, loadPerCore: 0 }),
		).toBe("Memory is 96% used");
		expect(
			holdReason({ diskPercent: 94, memPercent: 94, loadPerCore: 9 }),
		).toBeNull();
	});

	it("ranks a server with running builds below an idle one", () => {
		const calm = { diskPercent: 50, memPercent: 50, loadPerCore: 0.2 };
		expect(busyScore(calm, 1)).toBeGreaterThan(busyScore(calm, 0));
		expect(busyScore(calm, 0)).toBeLessThan(
			busyScore({ ...calm, loadPerCore: 2 }, 0),
		);
	});

	it("keeps the old build server when the queue chose nothing", () => {
		const app = { buildServerId: "b", serverId: "d" };
		expect(buildServerFor(app)).toBe("b");
		expect(buildServerFor({ ...app, buildServerId: null })).toBe("d");
		expect(buildServerFor(app, HOST_TARGET)).toBeNull();
		expect(buildServerFor(app, "x")).toBe("x");
	});

	it("quotes the note for the build log", () => {
		expect(buildNoteCommand()).toBe("");
		expect(buildNoteCommand("it's busy")).toBe(`echo '[build] it'\\''s busy';`);
	});
});
