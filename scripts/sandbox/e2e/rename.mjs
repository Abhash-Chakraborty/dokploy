// Rename app name end to end: a compose stack with a named volume, an
// application with a domain, and a Postgres with a row are deployed into the
// sandbox daemon, renamed, and must come back with their data, answer under
// the new name, and (application, database) still answer to the old one.
//   scripts/sandbox/sandbox.sh exec -- node scripts/sandbox/e2e/rename.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runChecks, signInOwner, sql, trpc } from "./lib.mjs";

assert.ok(
	process.env.DOCKER_HOST?.startsWith("tcp://127.0.0.1:"),
	"run through sandbox.sh exec so services land in the sandbox daemon",
);
const owner = await signInOwner();
const { check, finish } = runChecks();
const suffix = Date.now().toString(36).slice(-4);
const docker = (...args) =>
	execFileSync("docker", args, { encoding: "utf8", stdio: "pipe" }).trim();
const ok = (r) => {
	assert.ok(r.ok, r.error);
	return r.data;
};

const project = ok(
	await trpc("project.create", { name: `rename-${suffix}` }, owner),
);
const projectId = project.project?.projectId ?? project.projectId;
const one = ok(await trpc("project.one", { projectId }, owner, "query"));
const environmentId = one.environments[0].environmentId;

const waitFor = async (label, fn, tries = 90) => {
	let last;
	for (let i = 0; i < tries; i++) {
		try {
			const value = await fn();
			if (value) return value;
		} catch (error) {
			last = error;
		}
		await sleep(2_000);
	}
	throw new Error(`${label} timed out${last ? `: ${last.message}` : ""}`);
};

const statusOf = async (table, idColumn, id, column) => {
	const [row] =
		await sql`select ${sql(column)} as s from ${sql(table)} where ${sql(idColumn)} = ${id}`;
	return row?.s;
};

/** Runs a command in a throwaway container on dokploy-network. */
const onNetwork = (...cmd) =>
	docker(
		"run",
		"--rm",
		"--network",
		"dokploy-network",
		"alpine",
		"sh",
		"-c",
		cmd.join(" "),
	);

const rename = async (serviceType, serviceId, newAppName) => {
	const plan = ok(
		await trpc(
			"rename.plan",
			{ serviceType, serviceId, newAppName },
			owner,
			"query",
		),
	);
	const started = Date.now();
	const result = ok(
		await trpc(
			"rename.run",
			{
				serviceType,
				serviceId,
				newAppName,
				updateReferences: true,
				keepAlias: true,
			},
			owner,
		),
	);
	assert.ok(result.ok, `${result.error}\n${result.log.join("\n")}`);
	console.log(
		`  ${serviceType}: ${result.from} -> ${result.to} in ${Math.round((Date.now() - started) / 1000)} s, downtime ${
			result.downtimeMs === null
				? "none"
				: `${Math.round(result.downtimeMs / 1000)} s`
		}`,
	);
	return { plan, result };
};

await check(
	"compose stack keeps its volume data under the new name",
	async () => {
		const composeFile = [
			"services:",
			"  box:",
			"    image: alpine",
			'    command: ["sh", "-c", "sleep infinity"]',
			"    volumes:",
			"      - data:/data",
			"volumes:",
			"  data: {}",
			"",
		].join("\n");
		const created = ok(
			await trpc(
				"compose.create",
				{
					name: "stack",
					environmentId,
					composeType: "docker-compose",
					appName: `stack-${suffix}`,
				},
				owner,
			),
		);
		const composeId = created.composeId;
		ok(
			await trpc(
				"compose.update",
				{ composeId, composeFile, sourceType: "raw" },
				owner,
			),
		);
		ok(await trpc("compose.deploy", { composeId }, owner));
		await waitFor("compose deploy", async () => {
			const s = await statusOf(
				"compose",
				"composeId",
				composeId,
				"composeStatus",
			);
			if (s === "error") throw new Error("deploy failed");
			return s === "done";
		});
		const oldName = await statusOf(
			"compose",
			"composeId",
			composeId,
			"appName",
		);
		const container = await waitFor("container", () =>
			docker(
				"ps",
				"-q",
				"--filter",
				`label=com.docker.compose.project=${oldName}`,
			),
		);
		docker("exec", container, "sh", "-c", "echo kept > /data/proof.txt");

		const newName = `stack-renamed-${suffix}`;
		const { plan } = await rename("compose", composeId, newName);
		assert.ok(
			plan.volumes.some(
				(v) => v.from === `${oldName}_data` && v.to === `${newName}_data`,
			),
			JSON.stringify(plan.volumes),
		);
		await waitFor(
			"renamed compose done",
			async () =>
				(await statusOf("compose", "composeId", composeId, "composeStatus")) ===
				"done",
		);
		const next = await waitFor("new container", () =>
			docker(
				"ps",
				"-q",
				"--filter",
				`label=com.docker.compose.project=${newName}`,
			),
		);
		assert.equal(docker("exec", next, "cat", "/data/proof.txt"), "kept");
		assert.equal(
			docker(
				"ps",
				"-aq",
				"--filter",
				`label=com.docker.compose.project=${oldName}`,
			),
			"",
			"old containers are gone",
		);
		assert.equal(
			docker("volume", "inspect", "-f", "{{.Name}}", `${oldName}_data`),
			`${oldName}_data`,
			"the old volume is kept",
		);
	},
);

await check(
	"application with a domain moves with Traefik and keeps its old name as an alias",
	async () => {
		const created = ok(
			await trpc(
				"application.create",
				{ name: "web", environmentId, appName: `web-${suffix}` },
				owner,
			),
		);
		const applicationId = created.applicationId;
		ok(
			await trpc(
				"application.saveDockerProvider",
				{
					applicationId,
					dockerImage: "nginx:alpine",
					username: null,
					password: null,
					registryUrl: null,
				},
				owner,
			),
		);
		ok(
			await trpc(
				"domain.create",
				{
					applicationId,
					host: `web-${suffix}.localhost`,
					port: 80,
					https: false,
					certificateType: "none",
					domainType: "application",
				},
				owner,
			),
		);
		ok(await trpc("application.deploy", { applicationId }, owner));
		await waitFor("application deploy", async () => {
			const s = await statusOf(
				"application",
				"applicationId",
				applicationId,
				"applicationStatus",
			);
			if (s === "error") throw new Error("deploy failed");
			return s === "done";
		});
		const oldName = await statusOf(
			"application",
			"applicationId",
			applicationId,
			"appName",
		);
		await waitFor("old answers", () =>
			onNetwork(`wget -qO- http://${oldName}:80 | grep -q nginx && echo yes`),
		);

		const newName = `web-renamed-${suffix}`;
		await rename("application", applicationId, newName);
		assert.match(
			onNetwork(`wget -qO- http://${newName}:80 | head -c 200`),
			/nginx/i,
		);
		assert.match(
			onNetwork(`wget -qO- http://${oldName}:80 | head -c 200`),
			/nginx/i,
		);
		assert.throws(
			() => docker("service", "inspect", oldName),
			"old service removed",
		);
		const dynamic = path.join(
			process.cwd(),
			"apps/dokploy/.docker/traefik/dynamic",
		);
		const file = fs.readFileSync(path.join(dynamic, `${newName}.yml`), "utf8");
		assert.match(file, new RegExp(`${newName}-router-`));
		assert.match(file, new RegExp(`http://${newName}:80`));
		assert.ok(!file.includes(`${oldName}-router`), "no old router names");
		assert.ok(
			!fs.existsSync(path.join(dynamic, `${oldName}.yml`)),
			"old file removed",
		);
	},
);

await check(
	"postgres keeps its rows and the app pointing at it follows",
	async () => {
		const created = ok(
			await trpc(
				"postgres.create",
				{
					name: "db",
					appName: `db-${suffix}`,
					databaseName: "app",
					databaseUser: "app",
					databasePassword: "Sandbox-pass-123",
					dockerImage: "postgres:17-alpine",
					environmentId,
				},
				owner,
			),
		);
		const postgresId = created.postgresId;
		ok(await trpc("postgres.deploy", { postgresId }, owner));
		const oldName = await statusOf(
			"postgres",
			"postgresId",
			postgresId,
			"appName",
		);
		const psql = (name, query) => {
			const id = docker(
				"ps",
				"-q",
				"--filter",
				`label=com.docker.swarm.service.name=${name}`,
			);
			return docker(
				"exec",
				id,
				"psql",
				"-U",
				"app",
				"-d",
				"app",
				"-tAc",
				query,
			);
		};
		await waitFor("postgres up", () => psql(oldName, "select 1") === "1");
		psql(
			oldName,
			"create table proof (v text); insert into proof values ('kept')",
		);

		// A consumer whose env names the database's host.
		const consumer = ok(
			await trpc(
				"application.create",
				{ name: "consumer", environmentId, appName: `consumer-${suffix}` },
				owner,
			),
		);
		ok(
			await trpc(
				"application.saveEnvironment",
				{
					applicationId: consumer.applicationId,
					env: `DATABASE_URL=postgres://app:x@${oldName}:5432/app`,
					buildArgs: "",
					buildSecrets: "",
					createEnvFile: false,
				},
				owner,
			),
		);

		const newName = `db-renamed-${suffix}`;
		const { plan } = await rename("postgres", postgresId, newName);
		assert.ok(
			plan.references.some((r) => r.serviceId === consumer.applicationId),
			"the consumer was found",
		);
		assert.equal(psql(newName, "select v from proof"), "kept");
		assert.match(
			onNetwork(
				`apk add -q --no-cache postgresql-client >/dev/null && PGPASSWORD=Sandbox-pass-123 psql -h ${oldName} -U app -d app -tAc "select v from proof"`,
			),
			/kept/,
		);
		// Env is encrypted at rest and masked in reads, so reveal it.
		const after = ok(
			await trpc(
				"secrets.reveal",
				{ target: "application", id: consumer.applicationId },
				owner,
			),
		);
		assert.equal(
			after.env,
			`DATABASE_URL=postgres://app:x@${newName}:5432/app`,
		);
	},
);

await finish();
