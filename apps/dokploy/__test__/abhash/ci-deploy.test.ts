import {
	ciDeployRuleSchema,
	type DeployRun,
	deployedCommitLabel,
	deployTitle,
	pickRunToDeploy,
	runMatchesWorkflow,
	setEnvValue,
} from "@dokploy/server/services/abhash/ci/deploy-on-ci";
import { describe, expect, it } from "vitest";

const run = (over: Partial<DeployRun>): DeployRun => ({
	id: 1,
	name: "Release",
	path: ".github/workflows/release.yml",
	head_branch: "main",
	head_sha: "0167a83aaaabbbbccccddddeeeeffff000011112",
	status: "completed",
	conclusion: "success",
	created_at: "2026-12-14T10:00:00Z",
	...over,
});

const rule = ciDeployRuleSchema.parse({
	serviceType: "compose",
	serviceId: "p7Mz-NBXm0LioeaPAP0sn",
	workflow: "release.yml",
	branch: "main",
	envVar: "IMAGE_TAG",
});

describe("deploy when CI passes", () => {
	it("matches a workflow by file name, path or display name", () => {
		const r = run({});
		expect(runMatchesWorkflow(r, "release.yml")).toBe(true);
		expect(runMatchesWorkflow(r, ".github/workflows/release.yml")).toBe(true);
		expect(runMatchesWorkflow(r, "Release")).toBe(true);
		expect(runMatchesWorkflow(r, "checks.yml")).toBe(false);
		expect(
			runMatchesWorkflow(
				run({ path: ".github/workflows/release.yml@refs/heads/main" }),
				"release.yml",
			),
		).toBe(true);
	});

	it("deploys the newest green run of the workflow on the branch", () => {
		const picked = pickRunToDeploy(rule, [
			run({ id: 3, created_at: "2026-12-14T11:00:00Z", conclusion: "failure" }),
			run({ id: 2, created_at: "2026-12-14T10:30:00Z" }),
			run({ id: 4, created_at: "2026-12-14T12:00:00Z", head_branch: "dev" }),
			run({
				id: 5,
				created_at: "2026-12-14T12:00:00Z",
				path: ".github/workflows/checks.yml",
				name: "Checks",
			}),
			run({ id: 1 }),
		]);
		expect(picked?.id).toBe(2);
	});

	it("deploys each run once and never goes back to an older commit", () => {
		const runs = [run({ id: 2, created_at: "2026-12-14T10:30:00Z" })];
		expect(
			pickRunToDeploy({ ...rule, lastRunId: 2, lastRunAt: null }, runs),
		).toBeNull();
		expect(
			pickRunToDeploy(
				{ ...rule, lastRunId: 9, lastRunAt: "2026-12-14T11:00:00Z" },
				runs,
			),
		).toBeNull();
		expect(
			pickRunToDeploy(
				{ ...rule, lastRunId: 1, lastRunAt: "2026-12-14T10:00:00Z" },
				runs,
			)?.id,
		).toBe(2);
	});

	it("sets one variable and leaves every other line alone", () => {
		const env = [
			"# release",
			"IMAGE_TAG=old",
			"DATABASE_URL=${{secret.DB}}",
			"IMAGE_TAG_SUFFIX=x",
		].join("\n");
		expect(setEnvValue(env, "IMAGE_TAG", "0167a83aaaab")).toBe(
			[
				"# release",
				"IMAGE_TAG=0167a83aaaab",
				"DATABASE_URL=${{secret.DB}}",
				"IMAGE_TAG_SUFFIX=x",
			].join("\n"),
		);
		expect(setEnvValue("A=1\n", "IMAGE_TAG", "abc")).toBe("A=1\nIMAGE_TAG=abc");
		expect(setEnvValue("", "IMAGE_TAG", "abc")).toBe("IMAGE_TAG=abc");
		expect(setEnvValue(null, "IMAGE_TAG", "abc")).toBe("IMAGE_TAG=abc");
		expect(setEnvValue("export IMAGE_TAG=1", "IMAGE_TAG", "abc")).toBe(
			"IMAGE_TAG=abc",
		);
	});

	it("titles the deploy with the workflow and the short commit", () => {
		expect(deployTitle("release.yml", "0167a83aaaabbbbcccc")).toBe(
			"CI release.yml 0167a83aaaab",
		);
	});

	it("refuses names that aren't variables or branches", () => {
		expect(
			ciDeployRuleSchema.safeParse({ ...rule, envVar: "IMAGE TAG" }).success,
		).toBe(false);
		expect(
			ciDeployRuleSchema.safeParse({ ...rule, branch: "main; rm -rf /" })
				.success,
		).toBe(false);
	});
});

describe("deploy titles", () => {
	it("keeps a CI deploy's title and puts the commit in the description", () => {
		expect(
			deployedCommitLabel("CI release.yml f5e6df37c29f", {
				message: "ci: build on the bigger runner",
				hash: "f5e6df3",
			}),
		).toEqual({
			title: "CI release.yml f5e6df37c29f",
			description: "Commit: f5e6df3 ci: build on the bigger runner",
		});
		expect(
			deployedCommitLabel("Manual deployment", { message: "fix", hash: "abc" }),
		).toEqual({ title: "fix", description: "Commit: abc" });
	});
});
