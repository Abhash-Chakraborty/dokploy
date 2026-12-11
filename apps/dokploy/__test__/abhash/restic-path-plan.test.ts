import {
	directoryBackupCommand,
	directoryMountPath,
	dumpPlan,
	isDirectoryKind,
	RESTIC_HOST,
} from "@dokploy/server/services/abhash/backups/restic";
import { describe, expect, it } from "vitest";

describe("dumpPlan for folders", () => {
	it("reads the folder through a read-only container, not as the SSH user", () => {
		const plan = dumpPlan("path", {
			appName: "adguard",
			path: "/opt/dokploy-adguard",
		});
		expect(plan.command).toBe(
			"docker run --rm -v '/opt/dokploy-adguard:/data:ro' 'alpine:3.20' tar -cf - -C /data .",
		);
		expect(plan.filename).toBe("-opt-dokploy-adguard.tar");
	});

	it("uses the helper image from the platform defaults", () => {
		const plan = dumpPlan("volume", {
			appName: "data",
			helperImage: "registry.local/busybox:1.37",
		});
		expect(plan.command).toContain("'registry.local/busybox:1.37' tar");
	});

	it("quotes a path with spaces", () => {
		const plan = dumpPlan("path", { appName: "x", path: "/srv/my data" });
		expect(plan.command).toContain("-v '/srv/my data:/data:ro'");
	});

	it("backs up /etc/dokploy for Dokploy itself", () => {
		expect(dumpPlan("dokploy", { appName: "dokploy" }).command).toContain(
			"-v '/etc/dokploy:/data:ro'",
		);
	});
});

describe("directoryBackupCommand", () => {
	const env = { RESTIC_REPOSITORY: "s3:host/bucket", RESTIC_PASSWORD: "pw" };

	it("mounts a volume read-only and backs up the directory with a fixed host", () => {
		const command = directoryBackupCommand({
			kind: "volume",
			target: { appName: "app-data" },
			env,
			tags: ["policy:p1"],
		});
		expect(command).toContain("-v 'app-data:/backup/app-data:ro'");
		expect(command).toContain(`--host ${RESTIC_HOST}`);
		expect(command).toContain("--tag 'policy:p1' '/backup/app-data'");
		expect(command).not.toContain("--stdin");
		expect(command).not.toContain("tar -cf");
	});

	it("gives a folder a stable mount path so restic finds the parent snapshot", () => {
		const first = directoryMountPath("path", {
			appName: "x",
			path: "/opt/my data",
		});
		expect(first).toEqual({
			source: "/opt/my data",
			mountPath: "/backup/opt-my-data",
		});
		expect(directoryMountPath("dokploy", { appName: "dokploy" })).toEqual({
			source: "/etc/dokploy",
			mountPath: "/backup/etc-dokploy",
		});
	});

	it("only covers volumes and folders; databases still stream a dump", () => {
		expect(isDirectoryKind("volume")).toBe(true);
		expect(isDirectoryKind("path")).toBe(true);
		expect(isDirectoryKind("dokploy")).toBe(true);
		expect(isDirectoryKind("postgres")).toBe(false);
	});
});
