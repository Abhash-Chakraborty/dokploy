import { execFileSync } from "node:child_process";
import {
	dockerStepScripts,
	getCleanupSteps,
	setCleanupSteps,
} from "@dokploy/server/services/abhash/cleanup/steps";
import {
	getTidyPolicy,
	journalScript,
	setTidyPolicy,
} from "@dokploy/server/services/abhash/upkeep/tidy";
import { afterAll, describe, expect, it } from "vitest";

const serverId = `steps-test-${process.pid}`;

describe("cleanup steps are saved per server", () => {
	it("starts from the safe defaults and keeps what is saved", async () => {
		const fresh = await getCleanupSteps(serverId);
		expect(fresh).toMatchObject({
			containers: false,
			images: "dangling",
			buildCache: true,
			volumes: false,
			protect: ["rollback-keep-*", "*-prev-*"],
		});
		const saved = await setCleanupSteps(serverId, {
			...fresh,
			buildCacheGb: 20,
			protect: ["rollback-keep-*", "*-prev-*", "onlyoffice"],
		});
		expect(saved.buildCacheGb).toBe(20);
		expect((await getCleanupSteps(serverId)).protect).toContain("onlyoffice");
		// Other servers keep their own defaults.
		expect((await getCleanupSteps(`${serverId}-other`)).buildCacheGb).toBe(10);
	});

	it("refuses a pattern the shell would have to quote", async () => {
		const steps = await getCleanupSteps(serverId);
		await expect(
			setCleanupSteps(serverId, { ...steps, protect: ["x;rm -rf /"] }),
		).rejects.toThrow(/Patterns may only use/);
	});

	it("keeps the new tidy switches and the journal age", async () => {
		const before = await getTidyPolicy(serverId);
		expect(before).toMatchObject({
			journalDays: 30,
			platformImages: true,
			journal: true,
			packages: true,
		});
		const after = await setTidyPolicy(serverId, {
			...before,
			enabled: true,
			packages: false,
		});
		expect(after.packages).toBe(false);
		expect(after.journalDays).toBe(30);
		expect(journalScript(after.journalSizeMb, after.journalDays)).toContain(
			"--vacuum-time=30d",
		);
	});
});

// The sandbox hands the tests a throwaway Docker daemon. Never the host's.
const dockerHost = process.env.SANDBOX_DOCKER_HOST;
const docker = dockerHost?.startsWith("tcp://127.0.0.1:")
	? describe
	: describe.skip;

docker("the steps on a real Docker daemon", () => {
	const env = { ...process.env, DOCKER_HOST: dockerHost };
	const sh = (script: string) =>
		execFileSync("sh", ["-c", script], { env }).toString();
	const tag = `t${process.pid}`;
	const names = {
		old: `old-job-${tag}`,
		rollback: `rollback-keep-${tag}`,
		prev: `api-prev-${tag}`,
		labelled: `onlyoffice-${tag}`,
		holder: `holder-${tag}`,
	};

	afterAll(() => {
		sh(
			`docker rm -f ${Object.values(names).join(" ")} >/dev/null 2>&1; docker volume rm -f named-${tag} >/dev/null 2>&1; true`,
		);
	});

	it("removes only unprotected stopped containers and unused anonymous volumes", async () => {
		sh("docker pull -q alpine:3.20 >/dev/null");
		sh(`docker volume create named-${tag} >/dev/null`);
		sh(`docker create --name ${names.old} alpine:3.20 true >/dev/null`);
		sh(`docker create --name ${names.rollback} alpine:3.20 true >/dev/null`);
		sh(`docker create --name ${names.prev} alpine:3.20 true >/dev/null`);
		sh(
			`docker create --name ${names.labelled} --label dokploy.keep=true alpine:3.20 true >/dev/null`,
		);
		// A stopped container holding an anonymous volume: both must stay.
		sh(
			`docker create --name ${names.holder} -v /data alpine:3.20 true >/dev/null`,
		);
		const held = sh(
			`docker inspect -f '{{range .Mounts}}{{.Name}}{{end}}' ${names.holder}`,
		).trim();
		// An anonymous volume nothing uses any more.
		sh(
			`docker create --name orphan-${tag} -v /data alpine:3.20 true >/dev/null`,
		);
		const orphan = sh(
			`docker inspect -f '{{range .Mounts}}{{.Name}}{{end}}' orphan-${tag}`,
		).trim();
		sh(`docker rm orphan-${tag} >/dev/null`);

		const steps = await setCleanupSteps(serverId, {
			...(await getCleanupSteps(serverId)),
			containers: true,
			volumes: true,
			protect: ["rollback-keep-*", "*-prev-*", `holder-${tag}`],
		});
		for (const { script } of dockerStepScripts(steps)) sh(script);

		const left = sh("docker ps -a --format '{{.Names}}'").split("\n");
		expect(left).not.toContain(names.old);
		for (const kept of [
			names.rollback,
			names.prev,
			names.labelled,
			names.holder,
		])
			expect(left).toContain(kept);
		const volumes = sh("docker volume ls -q").split("\n");
		expect(volumes).toContain(held);
		expect(volumes).toContain(`named-${tag}`);
		expect(volumes).not.toContain(orphan);
		// The image a kept container uses is still there.
		expect(sh("docker image ls -q alpine:3.20").trim()).not.toBe("");
	});
});
