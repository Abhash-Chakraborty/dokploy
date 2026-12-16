import { volumeBackupInclude } from "@dokploy/server/utils/volume-backups/backup";
import { describe, expect, it } from "vitest";

// The storage meter, retention and Verify all list a volume job's files with
// this pattern. The meter used its own copy without .age and showed 0 bytes
// for every encrypted volume backup.
describe("volumeBackupInclude", () => {
	it("matches plain, rclone-crypt and age archives", () => {
		expect(volumeBackupInclude("merkdesk_data")).toBe(
			"merkdesk_data-*.{tar,tar.bin,tar.age}",
		);
	});
});
