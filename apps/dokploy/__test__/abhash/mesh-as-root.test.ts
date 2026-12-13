import { execFileSync } from "node:child_process";
import { asRoot } from "@dokploy/server/services/abhash/mesh/jobs";
import { parse } from "shell-quote";
import { describe, expect, it } from "vitest";

describe("asRoot", () => {
	it("leaves the command alone for root", () => {
		expect(asRoot("netbird up", "root")).toBe("netbird up");
	});

	it("leaves the command alone when the login is unknown", () => {
		expect(asRoot("netbird up", null)).toBe("netbird up");
		expect(asRoot("netbird up", undefined)).toBe("netbird up");
	});

	it("runs the whole chain under non-interactive sudo for other users", () => {
		const command =
			"curl -fsSL https://x/install.sh | sh && netbird up --setup-key 'fake-key'";
		const wrapped = asRoot(command, "deploy");
		// Parsed back, it is sudo running one shell with the exact chain.
		expect(parse(wrapped)).toEqual(["sudo", "-n", "sh", "-c", command]);
	});

	// The quoted chain must reach the inner shell byte for byte.
	it.skipIf(process.platform === "win32")(
		"passes the command through the quoting unchanged",
		() => {
			const command = `printf '%s|' "a b" 'c'"'"'d' && echo "$((1+1))"`;
			const expected = execFileSync("sh", ["-c", command], {
				encoding: "utf8",
			});
			const unwrapped = asRoot(command, "deploy").replace(/^sudo -n /, "");
			expect(execFileSync("sh", ["-c", unwrapped], { encoding: "utf8" })).toBe(
				expected,
			);
		},
	);
});
