import { execFileSync } from "node:child_process";
import {
	elevate,
	elevationMode,
	forgetElevation,
	moveIntoPlace,
	quoteForShell,
	sudoWrap,
} from "@dokploy/server/services/abhash/ssh/elevate";
import { afterEach, describe, expect, it, vi } from "vitest";

const bash = (script: string) =>
	execFileSync("bash", ["-c", script], { encoding: "utf8" });

describe("remote elevation", () => {
	afterEach(() => forgetElevation());

	it("quotes a command so bash -c runs it unchanged", () => {
		const command = `printf '%s|' "a b" 'it'"'"'s' "$((1+1))"; echo; echo "line two"`;
		expect(bash(`bash -c ${quoteForShell(command)}`)).toBe(bash(command));
	});

	it("wraps only sudo-mode commands", () => {
		expect(elevate("docker ps", "root")).toBe("docker ps");
		expect(elevate("docker ps", "plain")).toBe("docker ps");
		expect(elevate("docker ps", "sudo")).toBe(sudoWrap("docker ps"));
		expect(sudoWrap("echo 'x'")).toBe(`sudo -n -H bash -c 'echo '\\''x'\\'''`);
	});

	it("skips the probe for root and caches the answer per server", async () => {
		const run = vi.fn(async () => ({ stdout: "sudo\n" }));
		expect(await elevationMode("a", async () => "root", run)).toBe("root");
		expect(run).not.toHaveBeenCalled();

		expect(await elevationMode("b", async () => "deploy", run)).toBe("sudo");
		expect(await elevationMode("b", async () => "deploy", run)).toBe("sudo");
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("falls back to plain without caching when the probe fails", async () => {
		const run = vi
			.fn()
			.mockRejectedValueOnce(new Error("unreachable"))
			.mockResolvedValueOnce({ stdout: "plain\n" });
		expect(await elevationMode("c", async () => "deploy", run)).toBe("plain");
		expect(await elevationMode("c", async () => "deploy", run)).toBe("plain");
		expect(run).toHaveBeenCalledTimes(2);
	});

	it("moves a staged upload into place and removes it", () => {
		const dir = bash("mktemp -d").trim();
		bash(`printf 'hello' > ${dir}/staged`);
		bash(moveIntoPlace(`${dir}/staged`, `${dir}/nested/it's here.txt`));
		expect(bash(`cat "${dir}/nested/it's here.txt"`)).toBe("hello");
		expect(bash(`test -e ${dir}/staged && echo yes || echo no`).trim()).toBe(
			"no",
		);
		bash(`rm -rf ${dir}`);
	});
});
