import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { redactAuditValue } from "@dokploy/server/lib/audit-stream";
import {
	AGE_HEADER,
	ageDecryptStage,
	ageEncryptStage,
	BackupKeyRequired,
	ensureAgeCommand,
	isAgeIdentity,
	isAgeRecipient,
	isSealedBackup,
	readKeyPrelude,
	requireBackupKey,
	sealedObjectPath,
	unsealedName,
	WrongBackupKey,
	wrongKeyCheck,
} from "@dokploy/server/services/abhash/backup-crypt/age";
import { judgeLatestBackup } from "@dokploy/server/services/abhash/backup-crypt/check";
import {
	backupDeadline,
	previousRuns,
} from "@dokploy/server/services/abhash/backup-crypt/cron";
import {
	buildVolumeVerifyScript,
	buildWebServerVerifyScript,
	parseVolumeVerify,
	parseWebServerVerify,
	volumeBackupInclude,
} from "@dokploy/server/services/abhash/backup-crypt/verify";
import {
	bundlePathFor,
	openBundle,
	pairBackups,
	sealBundle,
	WrongMasterKey,
} from "@dokploy/server/services/abhash/recovery";
import { newAgeKeyPair } from "@dokploy/server/services/abhash/secret-mirror/r2-age";
import type { BackupSchedule } from "@dokploy/server/services/backup";
import type { Destination } from "@dokploy/server/services/destination";
import { companionKept } from "@dokploy/server/utils/backups";
import { redactRcloneCredentials } from "@dokploy/server/utils/backups/redact";
import {
	getBackupCommand,
	getBackupFilesInclude,
	getUploadRemote,
} from "@dokploy/server/utils/backups/utils";
import {
	buildDrillCommands,
	buildRestoreDrillScript,
} from "@dokploy/server/utils/restore/drill";
import { getRestoreCommand } from "@dokploy/server/utils/restore/utils";
import { afterAll, describe, expect, it } from "vitest";

const RECIPIENT = `age1${"q".repeat(58)}`;
const IDENTITY = `AGE-SECRET-KEY-1${"Q".repeat(58)}`;

const destination = (overrides: Partial<Destination> = {}) =>
	({
		destinationId: "dest-1",
		organizationId: "org-1",
		name: "dest",
		bucket: "bucket",
		accessKey: "ak",
		secretAccessKey: "sk",
		region: "us-east-1",
		endpoint: "http://s3.local",
		provider: null,
		additionalFlags: [],
		encryptionEnabled: false,
		encryptionKey: null,
		ageEncryption: false,
		ageRecipient: null,
		createdAt: new Date(),
		...overrides,
	}) as Destination;

describe("age round trip", () => {
	it("opens with the matching key and refuses any other", async () => {
		const { identity, recipient } = await newAgeKeyPair();
		expect(isAgeIdentity(identity)).toBe(true);
		expect(isAgeRecipient(recipient)).toBe(true);
		expect(isAgeRecipient(identity)).toBe(false);

		const bundle = {
			format: "dokploy-key-bundle",
			version: 1,
			createdAt: "2026-12-16T00:00:00Z",
			dokployUrl: "https://dokploy.example.com",
			backupFile: "w-1.zip.age",
			keys: {
				authSecret: null,
				encryptionKey: null,
				databaseKeys: "line",
				vaultKeyring: null,
				backupEncryptionKey: null,
			},
			summary: null,
		} as const;
		const sealed = await sealBundle(bundle, recipient);
		expect((await openBundle(identity, sealed)).backupFile).toBe("w-1.zip.age");

		const other = await newAgeKeyPair();
		await expect(openBundle(other.identity, sealed)).rejects.toThrow(
			WrongMasterKey,
		);
	});
});

describe("names and patterns", () => {
	it("tells sealed backups from key bundles", () => {
		expect(isSealedBackup("app-2026.sql.gz.age")).toBe(true);
		expect(isSealedBackup("webserver-backup-2026.zip.age")).toBe(true);
		expect(isSealedBackup("webserver-backup-2026.zip.keys.age")).toBe(false);
		expect(isSealedBackup("app-2026.sql.gz")).toBe(false);
		expect(unsealedName("a/b.bson.gz.age")).toBe("a/b.bson.gz");
		expect(sealedObjectPath("a/b.tar", RECIPIENT)).toBe("a/b.tar.age");
		expect(sealedObjectPath("a/b.tar", null)).toBe("a/b.tar");
	});

	it("lists and prunes .age backups", () => {
		const backup = {
			databaseType: "postgres",
			appName: "pg-app",
			customName: null,
		} as unknown as BackupSchedule;
		expect(getBackupFilesInclude(backup)).toContain("sql.gz.age");
		expect(
			getBackupFilesInclude({
				...backup,
				databaseType: "web-server",
			} as BackupSchedule),
		).toBe("{*.zip,*.zip.bin,*.zip.age}");
		expect(volumeBackupInclude("data")).toBe("data-*.{tar,tar.bin,tar.age}");
	});

	it("keeps a sealed backup's checksum and key bundle with it", () => {
		const kept = new Set(["w-1.zip.age", "w-2.zip.bin"]);
		expect(companionKept("w-1.zip.age.sha256", kept)).toBe(true);
		expect(companionKept("w-1.zip.keys.age", kept)).toBe(true);
		expect(companionKept("w-2.zip.keys.age", kept)).toBe(true);
		expect(companionKept("w-0.zip.keys.age", kept)).toBe(false);
		expect(companionKept("w-0.zip.age.sha256", kept)).toBe(false);
	});

	it("pairs a sealed web-server backup with its bundle", () => {
		expect(bundlePathFor("dokploy/w-1.zip.age")).toBe(
			"dokploy/w-1.zip.keys.age",
		);
		const [backup] = pairBackups([
			{ Path: "dokploy/w-1.zip.age", Size: 10, ModTime: "2026-12-01" },
			{ Path: "dokploy/w-1.zip.keys.age", Size: 1, ModTime: "2026-12-01" },
		]);
		expect(backup).toMatchObject({ path: "dokploy/w-1.zip.age", sealed: true });
	});
});

describe("command builders", () => {
	it("never uses rclone crypt once age encryption is on", () => {
		const both = destination({
			encryptionEnabled: true,
			encryptionKey: "0123456789abcdef",
			ageEncryption: true,
		});
		expect(getUploadRemote(both, "x/a.sql.gz.age")).toBe(
			":s3:bucket/x/a.sql.gz.age",
		);
	});

	it("encrypts the dump stream before it reaches rclone", () => {
		const backup = {
			backupType: "database",
			databaseType: "postgres",
			database: "app",
			postgres: { appName: "pg", databaseUser: "postgres" },
		} as unknown as BackupSchedule;
		const command = getBackupCommand(
			backup,
			["--s3-provider=x"],
			":s3:bucket/pg/a.sql.gz.age",
			"/tmp/log",
			RECIPIENT,
		);
		const dump = command.indexOf("pg_dump");
		const sealed = command.indexOf(`| age -r ${RECIPIENT}`, dump);
		expect(dump).toBeGreaterThan(0);
		expect(sealed).toBeGreaterThan(dump);
		expect(command.indexOf("rclone rcat", dump)).toBeGreaterThan(sealed);
		expect(command).toContain("apt-get install -y -q age");
		expect(
			getBackupCommand(backup, [], ":s3:bucket/pg/a.sql.gz", "/tmp/log"),
		).not.toContain("age -r");
	});

	it("rejects a recipient that isn't an age public key", () => {
		expect(() => ageEncryptStage("age1; rm -rf /")).toThrow();
	});

	it("decrypts from a process substitution, not a file or argument", () => {
		expect(ageDecryptStage).toBe(
			`age -d -i <(printf '%s\\n' "$DOKPLOY_AGE_KEY")`,
		);
		expect(readKeyPrelude).toContain("exec </dev/null");
	});

	it("opens a sealed mongo dump in a folder removed on exit", () => {
		const command = getRestoreCommand({
			appName: "mongo-app",
			type: "mongo",
			restoreType: "database",
			credentials: {
				database: "app",
				databaseUser: "u",
				databasePassword: "p",
			},
			rcloneCommand: "rclone copy :s3:bucket/m/a.bson.gz.age",
			backupFile: "m/a.bson.gz.age",
		});
		expect(command).toContain(`trap 'rm -rf "$DOKPLOY_RESTORE_DIR"' EXIT`);
		expect(command).toContain(`${ageDecryptStage} -o a.bson.gz a.bson.gz.age`);
		expect(command).toContain("gunzip -f a.bson.gz");
	});

	it("restores a mongo dump into a renamed scratch database", () => {
		const commands = buildDrillCommands("mongo", "dokploy_drill_x", {
			databaseUser: "root",
			databasePassword: "pw",
			sourceDatabase: "shop",
		});
		expect(commands.restore).toContain('--nsFrom="$SRC.*" --nsTo="$DST.*"');
		expect(commands.restore).toContain("SRC=shop");
		expect(commands.drop).toContain("dropDatabase");
		expect(commands.verify).toContain("getCollectionNames().length");
	});

	it("fails a drill whose download or decrypt broke part way", () => {
		const script = buildRestoreDrillScript({
			containerSearchCommand: "echo x",
			rcloneCommand: "false | gunzip",
			commands: buildDrillCommands("postgres", "dokploy_drill_x", {
				databaseUser: "postgres",
				databasePassword: "",
			}),
		});
		expect(script).toContain('DRILL_PIPE=("${PIPESTATUS[@]}")');
	});

	it("verifies a volume in a throwaway volume it always removes", () => {
		const script = buildVolumeVerifyScript({
			stream: "rclone cat :s3:b/v.tar",
			workRoot: "/etc/dokploy/volume-backups/.verify",
			volume: "dokploy-verify-abc",
		});
		expect(script).toContain("trap cleanup EXIT");
		expect(script).toContain('docker volume rm -f "$VOL"');
		expect(script).toContain("PRAGMA integrity_check;");
		expect(buildWebServerVerifyScript("rclone cat x")).toContain("PGDMP");
	});
});

describe("verify results", () => {
	it("reads a volume verify", () => {
		expect(
			parseVolumeVerify("VERIFY_FILES:1200\nVERIFY_KB:2048\nVERIFY_SQLITE:2"),
		).toEqual({
			passed: true,
			detail:
				"Restored 1,200 files (2.0 MB) into a scratch volume; 2 SQLite databases passed integrity_check.",
		});
		expect(parseVolumeVerify("VERIFY_FILES:0\nVERIFY_KB:0").passed).toBe(false);
		expect(
			parseVolumeVerify(
				"VERIFY_FILES:3\nVERIFY_KB:9\nVERIFY_SQLITE:1\nVERIFY_SQLITE_BAD: data/app.db",
			).detail,
		).toBe("SQLite integrity_check failed for: data/app.db.");
		expect(
			parseVolumeVerify("VERIFY_ERROR:could not install sqlite3").passed,
		).toBe(false);
	});

	it("reads a web-server verify", () => {
		expect(
			parseWebServerVerify(
				"VERIFY_FILES:40\nVERIFY_DB_BYTES:2097152\nVERIFY_MANIFEST:1",
			),
		).toEqual({
			passed: true,
			detail: "Unpacked cleanly: a 2.0 MB database dump and 40 files.",
		});
		expect(
			parseWebServerVerify("VERIFY_ERROR:database.sql is missing").detail,
		).toBe("Unpacked, but database.sql is missing.");
	});
});

describe("schedule check", () => {
	const now = new Date("2026-12-16T12:00:00Z");

	it("finds the last runs of a schedule", () => {
		expect(previousRuns("0 3 * * *", now).map((d) => d.toISOString())).toEqual([
			"2026-12-16T03:00:00.000Z",
			"2026-12-15T03:00:00.000Z",
		]);
		expect(previousRuns("@weekly", now)[0]?.toISOString()).toBe(
			"2026-12-13T00:00:00.000Z",
		);
		expect(previousRuns("0 0 0 * * 1-5", now)[0]?.getUTCDay()).toBe(3);
	});

	it("allows a run that may still be uploading", () => {
		const early = new Date("2026-12-16T04:00:00Z");
		expect(backupDeadline("0 3 * * *", early)?.toISOString()).toBe(
			"2026-12-15T02:00:00.000Z",
		);
		expect(backupDeadline("0 3 * * *", now)?.toISOString()).toBe(
			"2026-12-16T02:00:00.000Z",
		);
	});

	it("passes a fresh, non-empty, well-formed backup", () => {
		const file = {
			path: "p/a.sql.gz.age",
			name: "a.sql.gz.age",
			size: 2048,
			modifiedAt: "2026-12-16T03:05:00Z",
		};
		expect(
			judgeLatestBackup({
				file,
				schedule: "0 3 * * *",
				now,
				header: AGE_HEADER,
			}).passed,
		).toBe(true);
		expect(
			judgeLatestBackup({ file, schedule: "0 3 * * *", now, header: "PK" })
				.detail,
		).toMatch(/age header/);
		expect(
			judgeLatestBackup({
				file: { ...file, modifiedAt: "2026-12-10T03:05:00Z" },
				schedule: "0 3 * * *",
				now,
				header: AGE_HEADER,
			}).passed,
		).toBe(false);
		expect(
			judgeLatestBackup({
				file: { ...file, size: 0 },
				schedule: "0 3 * * *",
				now,
			}).passed,
		).toBe(false);
		expect(
			judgeLatestBackup({ file: null, schedule: "0 3 * * *", now }).passed,
		).toBe(false);
	});
});

describe("the key", () => {
	it("is checked before anything runs", () => {
		expect(() => requireBackupKey(undefined)).toThrow(BackupKeyRequired);
		expect(() => requireBackupKey("not a key")).toThrow(WrongBackupKey);
		expect(requireBackupKey(` ${IDENTITY}\n`)).toBe(IDENTITY);
	});

	it("is redacted from logs and audit events", () => {
		expect(redactRcloneCredentials(`age: bad key ${IDENTITY}`)).toBe(
			"age: bad key [REDACTED]",
		);
		expect(new WrongBackupKey().message).toContain("AGE-SECRET-KEY-1");
		expect(redactRcloneCredentials(new WrongBackupKey().message)).toBe(
			new WrongBackupKey().message,
		);
		expect(redactAuditValue({ decryptionKey: IDENTITY })).toEqual({
			decryptionKey: "[redacted]",
		});
		expect(redactAuditValue({ note: `key ${IDENTITY}` })).toEqual({
			note: "[redacted]",
		});
	});
});

// A stand-in for the age binary: "encrypts" by writing the header and the
// recipient, "decrypts" only with the identity in FAKE_AGE_KEY, and logs its
// arguments so the test can show the key never reaches a command line.
const fakeAge = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_AGE_ARGV"
mode=dec; id=""
while [ $# -gt 0 ]; do
	case "$1" in
		-d) mode=dec ;;
		-i) id="$2"; shift ;;
		-r) mode=enc; shift ;;
	esac
	shift
done
if [ "$mode" = enc ]; then echo "${AGE_HEADER}"; cat; exit 0; fi
key=$(cat "$id")
if [ "$key" != "$FAKE_AGE_KEY" ]; then echo "age: error: no identity matched any of the recipients" >&2; exit 1; fi
tail -n +2
`;

const hasBash =
	spawnSync("bash", ["-c", "echo ok"]).stdout?.toString().trim() === "ok";

describe.skipIf(!hasBash)("a sealed script, run with bash", () => {
	const dir = mkdtempSync(join(tmpdir(), "backup-crypt-"));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, "age"), fakeAge);
	chmodSync(join(dir, "age"), 0o755);
	const sealedFile = join(dir, "backup.age").replaceAll("\\", "/");
	writeFileSync(sealedFile, `${AGE_HEADER}\nhello from the dump\n`);
	const argvLog = join(dir, "argv.log").replaceAll("\\", "/");

	const run = (key: string) => {
		const script = [
			readKeyPrelude,
			ensureAgeCommand,
			wrongKeyCheck(`head -c 4096 ${sealedFile}`),
			`cat ${sealedFile} | ${ageDecryptStage}`,
		].join("\n");
		return spawnSync("bash", ["-c", script], {
			input: `${key}\n`,
			env: {
				...process.env,
				PATH: `${dir}${delimiter}${process.env.PATH}`,
				FAKE_AGE_KEY: IDENTITY,
				FAKE_AGE_ARGV: argvLog,
			},
			encoding: "utf8",
		});
	};

	it("opens the backup with the right key", () => {
		const result = run(IDENTITY);
		expect(result.stderr).toBe("");
		expect(result.stdout).toBe("hello from the dump\n");
		expect(readFileSync(argvLog, "utf8")).not.toContain("AGE-SECRET-KEY");
	});

	it("stops at the key check with the wrong key", () => {
		const result = run(`AGE-SECRET-KEY-1${"Z".repeat(58)}`);
		expect(result.status).toBe(65);
		expect(result.stderr).toContain("DOKPLOY_AGE_WRONG_KEY");
		expect(result.stdout).toBe("");
	});
});
