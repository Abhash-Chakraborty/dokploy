import {
	hostReachChecks,
	lostPorts,
} from "@dokploy/server/services/abhash/baseline/service";
import { describe, expect, it } from "vitest";

describe("hostReachChecks", () => {
	it("leaves SSH out when the host is on a mesh", () => {
		expect(
			hostReachChecks({
				serverIp: "179.198.205.74",
				meshIp: "100.67.37.73",
				webPort: 3000,
				sshPort: 22,
			}),
		).toEqual([
			{ host: "179.198.205.74", port: 3000 },
			{ host: "100.67.37.73", port: 3000 },
		]);
	});

	it("checks SSH on the public address without a mesh", () => {
		expect(
			hostReachChecks({
				serverIp: "203.0.113.5",
				meshIp: null,
				webPort: 3000,
				sshPort: 2222,
			}),
		).toEqual([
			{ host: "203.0.113.5", port: 3000 },
			{ host: "203.0.113.5", port: 2222 },
		]);
	});

	it("checks nothing when no address is known", () => {
		expect(
			hostReachChecks({
				serverIp: null,
				meshIp: null,
				webPort: 3000,
				sshPort: 22,
			}),
		).toEqual([]);
	});
});

describe("lostPorts", () => {
	const probed = [
		{ host: "public", port: 22 },
		{ host: "mesh", port: 22 },
		{ host: "public", port: 3000 },
	];

	it("is fine while one address that answered still answers", () => {
		expect(lostPorts(probed, [true, true, true], [false, true, true])).toEqual(
			[],
		);
	});

	it("reports a port once every address stopped answering", () => {
		expect(lostPorts(probed, [true, true, true], [false, false, true])).toEqual(
			[
				{ host: "public", port: 22 },
				{ host: "mesh", port: 22 },
			],
		);
	});

	it("ignores addresses that never answered", () => {
		expect(
			lostPorts(probed, [false, false, true], [false, false, true]),
		).toEqual([]);
	});
});
