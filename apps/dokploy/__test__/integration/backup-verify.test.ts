import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	rmSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WrongBackupKey } from "@dokploy/server/services/abhash/backup-crypt/age";
import type { BackupSchedule } from "@dokploy/server/services/backup";
import type { Destination } from "@dokploy/server/services/destination";
import {
	getBackupCommand,
	getComposeContainerCommand,
} from "@dokploy/server/utils/backups/utils";
import type { DrillDatabaseType } from "@dokploy/server/utils/restore/drill";
import { runRestoreDrill } from "@dokploy/server/utils/restore/run-drill";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Backs up a real database, encrypts it with real age and runs Verify the way
// the button does. Comparing the script's text let a Verify that could never
// pass reach production. Only rclone is replaced, by one that uses a folder.
const enabled = process.env.BACKUP_VERIFY_TEST === "1";
const live = enabled ? describe : describe.skip;

const suffix = nanoid(8)
	.toLowerCase()
	.replace(/[^a-z0-9]/g, "x");
const project = `verify-${suffix}`;
const password = "source-pw";

const engines: Record<
	DrillDatabaseType,
	{ image: string; env: string[]; user: string; seed: string[] }
> = {
	postgres: {
		image: "postgres:16-alpine",
		env: [
			"POSTGRES_USER=app",
			`POSTGRES_PASSWORD=${password}`,
			"POSTGRES_DB=shop",
		],
		user: "app",
		seed: [
			"psql",
			"-h",
			"127.0.0.1",
			"-U",
			"app",
			"-d",
			"shop",
			"-c",
			"create table if not exists widgets(id int); create table if not exists orders(id int)",
		],
	},
	mysql: {
		image: "mysql:8.4",
		env: [`MYSQL_ROOT_PASSWORD=${password}`, "MYSQL_DATABASE=shop"],
		user: "root",
		seed: [
			"mysql",
			"-h127.0.0.1",
			"-uroot",
			`-p${password}`,
			"shop",
			"-e",
			"create table if not exists widgets(id int); create table if not exists orders(id int)",
		],
	},
	mariadb: {
		image: "mariadb:11.4",
		env: [`MARIADB_ROOT_PASSWORD=${password}`, "MARIADB_DATABASE=shop"],
		user: "root",
		seed: [
			"mariadb",
			"-h127.0.0.1",
			"-uroot",
			`-p${password}`,
			"shop",
			"-e",
			"create table if not exists widgets(id int); create table if not exists orders(id int)",
		],
	},
	mongo: {
		image: "mongo:7",
		env: [
			"MONGO_INITDB_ROOT_USERNAME=root",
			`MONGO_INITDB_ROOT_PASSWORD=${password}`,
		],
		user: "root",
		seed: [
			"mongosh",
			"--quiet",
			"--host",
			"127.0.0.1",
			"-u",
			"root",
			"-p",
			password,
			"--authenticationDatabase",
			"admin",
			"shop",
			"--eval",
			"db.widgets.insertOne({a:1}); db.orders.insertOne({a:1})",
		],
	},
};
const types = Object.keys(engines) as DrillDatabaseType[];

const destination = {
	bucket: "bucket",
	accessKey: "x",
	secretAccessKey: "x",
	region: "auto",
	endpoint: "https://s3.invalid",
	provider: "Cloudflare",
	additionalFlags: [],
	encryptionEnabled: false,
	ageEncryption: true,
} as unknown as Destination;

let dir = "";
const originalPath = process.env.PATH;
const newKey = () => {
	const output = execFileSync("age-keygen", { encoding: "utf8" });
	return {
		identity: /AGE-SECRET-KEY-1\S+/.exec(output)?.[0] ?? "",
		recipient: /age1[a-z0-9]+/.exec(output)?.[0] ?? "",
	};
};
let key = { identity: "", recipient: "" };

const container = (type: DrillDatabaseType) => `${project}-${type}`;
const objectPath = (type: DrillDatabaseType) => `${type}.gz.age`;
const stored = (type: DrillDatabaseType) =>
	path.join(dir, "store", "bucket", objectPath(type));

const metadata = (type: DrillDatabaseType) => ({
	[type]:
		type === "mysql"
			? { databaseRootPassword: password }
			: { databaseUser: engines[type].user, databasePassword: password },
});

const verify = (
	type: DrillDatabaseType,
	options: { key?: string; service?: string } = {},
) =>
	runRestoreDrill({
		type,
		appName: "",
		databaseUser: engines[type].user,
		databasePassword: password,
		backupFile: objectPath(type),
		destination,
		serverId: null,
		containerSearchCommand: getComposeContainerCommand(
			project,
			options.service ?? type,
			"docker-compose",
		),
		sourceDatabase: "shop",
		decryptionKey: options.key ?? key.identity,
	});

// Rows written after the backup: a verify that touches live data loses them.
const liveRows = (type: DrillDatabaseType, write: boolean) => {
	const sql = write
		? "insert into widgets values (42)"
		: "select count(*) from widgets";
	const command = {
		postgres: ["psql", "-U", "app", "-d", "shop", "-tAc", sql],
		mysql: ["mysql", "-uroot", `-p${password}`, "shop", "-Ne", sql],
		mariadb: ["mariadb", "-uroot", `-p${password}`, "shop", "-Ne", sql],
		mongo: [
			"mongosh",
			"--quiet",
			"-u",
			"root",
			"-p",
			password,
			"--authenticationDatabase",
			"admin",
			"shop",
			"--eval",
			write ? "db.widgets.insertOne({a:42})" : "db.widgets.countDocuments()",
		],
	}[type];
	return execFileSync("docker", ["exec", container(type), ...command], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();
};

const listDatabases = (type: DrillDatabaseType) => {
	const command = {
		postgres: ["psql", "-U", "app", "-d", "shop", "-tAc", "\\l"],
		mysql: ["mysql", "-uroot", `-p${password}`, "-e", "show databases"],
		mariadb: ["mariadb", "-uroot", `-p${password}`, "-e", "show databases"],
		mongo: [
			"mongosh",
			"--quiet",
			"-u",
			"root",
			"-p",
			password,
			"--authenticationDatabase",
			"admin",
			"--eval",
			"db.adminCommand('listDatabases').databases.forEach(d => print(d.name))",
		],
	}[type];
	return execFileSync("docker", ["exec", container(type), ...command], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
	});
};

beforeAll(async () => {
	if (!enabled) return;
	dir = mkdtempSync(path.join(tmpdir(), "backup-verify-"));
	const rclone = path.join(dir, "rclone");
	writeFileSync(
		rclone,
		`#!/bin/bash
set -e
HEAD=""
OBJECT=""
COMMAND="$1"
shift
while [ $# -gt 0 ]; do
	case "$1" in
		--head) HEAD="$2"; shift ;;
		:s3:*) OBJECT="${dir}/store/\${1#:s3:}" ;;
	esac
	shift
done
case "$COMMAND" in
	rcat) mkdir -p "$(dirname "$OBJECT")"; cat > "$OBJECT" ;;
	cat) if [ -n "$HEAD" ]; then head -c "$HEAD" "$OBJECT"; else cat "$OBJECT"; fi ;;
	*) echo "unexpected rclone $COMMAND" >&2; exit 1 ;;
esac
`,
	);
	chmodSync(rclone, 0o755);
	process.env.PATH = `${dir}:${originalPath}`;
	key = newKey();

	for (const type of types) {
		execFileSync("docker", [
			"run",
			"-d",
			"--name",
			container(type),
			"--label",
			`com.docker.compose.project=${project}`,
			"--label",
			`com.docker.compose.service=${type}`,
			...engines[type].env.flatMap((value) => ["-e", value]),
			engines[type].image,
		]);
	}
	for (const type of types) {
		// The images start a temporary server first, which only listens on the
		// socket. A query over TCP therefore means the real one is up.
		for (let attempt = 0; ; attempt++) {
			const seeded = spawnSync(
				"docker",
				["exec", container(type), ...engines[type].seed],
				{ encoding: "utf8" },
			);
			if (seeded.status === 0) break;
			if (attempt === 89) {
				throw new Error(`${type} did not start: ${seeded.stderr}`);
			}
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}
		const log = path.join(dir, `${type}.log`);
		const command = getBackupCommand(
			{
				backupType: "compose",
				databaseType: type,
				database: "shop",
				serviceName: type,
				compose: { appName: project, composeType: "docker-compose" },
				metadata: metadata(type),
			} as unknown as BackupSchedule,
			[],
			`:s3:bucket/${objectPath(type)}`,
			log,
			key.recipient,
		);
		execFileSync("bash", ["-c", command]);
	}
}, 300_000);

afterAll(() => {
	process.env.PATH = originalPath;
	if (!enabled) return;
	for (const type of types) {
		spawnSync("docker", ["rm", "-f", "-v", container(type)]);
	}
	if (dir) rmSync(dir, { recursive: true, force: true });
});

live("Verify against real databases", () => {
	it.each(types)(
		"restores an encrypted %s backup and counts it",
		async (type) => {
			expect(existsSync(stored(type))).toBe(true);
			const result = await verify(type);
			expect(result).toMatchObject({ passed: true, tableCount: 2 });
		},
	);

	it.each(types)("leaves no scratch database behind in %s", (type) => {
		expect(listDatabases(type)).toContain("shop");
		expect(listDatabases(type)).not.toContain("dokploy_drill_");
	});

	it("refuses another key before it touches the database", async () => {
		await expect(
			verify("postgres", { key: newKey().identity }),
		).rejects.toBeInstanceOf(WrongBackupKey);
	});

	it("says so when the database is not running", async () => {
		const result = await verify("postgres", { service: "gone" });
		expect(result).toMatchObject({
			passed: false,
			detail: "database container not found",
		});
	});

	it("fails a backup that was cut short", async () => {
		truncateSync(stored("postgres"), 400);
		expect((await verify("postgres")).passed).toBe(false);
	});
});
