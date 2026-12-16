// Per-scope rights end to end: a member with Viewer on one project and
// Developer on another gets different flags for each, may only move services
// into the project they can create in, and only gets picker lists there.
// Writes the member and ids to $SCOPED_UI_OUT for a browser check.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { auth, runChecks, signInOwner, sql, trpc } from "./lib.mjs";

const owner = await signInOwner();
const { check, finish } = runChecks();
const suffix = Date.now().toString(36);

const mkProject = async (name) => {
	const created = await trpc(
		"project.create",
		{ name: `${name}-${suffix}` },
		owner,
	);
	assert.ok(created.ok, created.error);
	const projectId = created.data.project?.projectId ?? created.data.projectId;
	const one = await trpc("project.one", { projectId }, owner, "query");
	assert.ok(one.ok, one.error);
	const environmentId = one.data.environments[0].environmentId;
	const app = await trpc(
		"application.create",
		{ name: `${name}-app`, environmentId },
		owner,
	);
	assert.ok(app.ok, app.error);
	return { projectId, environmentId, app: app.data };
};

const A = await mkProject("viewer");
const B = await mkProject("developer");
const env = await trpc(
	"environment.create",
	{ projectId: B.projectId, name: `second-${suffix}` },
	owner,
);
assert.ok(env.ok, env.error);
const B2 = env.data.environmentId;

const dev = {
	email: `scoped-${suffix}@sandbox.test`,
	password: "Sandbox-pass-123",
};
const created = await trpc(
	"user.createUserWithCredentials",
	{ ...dev, role: "member" },
	owner,
);
assert.ok(created.ok, created.error);
const [{ id: devId }] =
	await sql`select id from "user" where email = ${dev.email}`;
for (const [role, scopeId] of [
	["viewer", A.projectId],
	["developer", B.projectId],
]) {
	const r = await trpc(
		"access.bindings.create",
		{
			subjectType: "user",
			subjectId: devId,
			role,
			scopeType: "project",
			scopeId,
		},
		owner,
	);
	assert.ok(r.ok, r.error);
}
const on = await trpc("access.setEnabled", { enabled: true }, owner);
assert.ok(on.ok, on.error);

const signIn = await auth("/sign-in/email", dev);
assert.equal(signIn.status, 200, signIn.text);
const member = signIn.cookie;

const scoped = async (input) => {
	const r = await trpc("user.getScopedPermissions", input, member, "query");
	assert.ok(r.ok, r.error);
	return r.data;
};

await check("each service gets the rights of its project", async () => {
	const a = await scoped({ serviceId: A.app.applicationId });
	const b = await scoped({ serviceId: B.app.applicationId });
	assert.equal(a.service.read, true);
	assert.equal(a.service.create, false);
	assert.equal(a.deployment.create, false);
	assert.equal(b.service.create, true);
	assert.equal(b.deployment.create, true);
});

await check("the organization-wide flags still say yes somewhere", async () => {
	const r = await trpc("user.getPermissions", undefined, member, "query");
	assert.ok(r.ok, r.error);
	assert.equal(r.data.service.create, true);
});

await check("create targets list only the developer project", async () => {
	const r = await trpc(
		"serviceScope.createTargets",
		undefined,
		member,
		"query",
	);
	assert.ok(r.ok, r.error);
	assert.deepEqual(
		r.data.map((p) => p.projectId),
		[B.projectId],
	);
});

await check("moving into the viewer project is refused", async () => {
	const r = await trpc(
		"application.move",
		{
			applicationId: B.app.applicationId,
			targetEnvironmentId: A.environmentId,
		},
		member,
	);
	assert.equal(r.ok, false, "moved into a project without create");
});

await check("moving within the developer project works", async () => {
	const r = await trpc(
		"application.move",
		{ applicationId: B.app.applicationId, targetEnvironmentId: B2 },
		member,
	);
	assert.ok(r.ok, r.error);
});

await check("picker lists follow the service", async () => {
	const a = await trpc(
		"serviceScope.registries",
		{ serviceId: A.app.applicationId },
		member,
		"query",
	);
	assert.equal(a.ok, false);
	const b = await trpc(
		"serviceScope.registries",
		{ serviceId: B.app.applicationId },
		member,
		"query",
	);
	assert.ok(b.ok, b.error);
	const d = await trpc(
		"serviceScope.destinations",
		{ serviceId: B.app.applicationId, kind: "volumeBackup" },
		member,
		"query",
	);
	assert.ok(d.ok, d.error);
	const orgWide = await trpc("destination.all", undefined, member, "query");
	assert.equal(orgWide.ok, false);
});

if (process.env.SCOPED_UI_OUT) {
	writeFileSync(
		process.env.SCOPED_UI_OUT,
		JSON.stringify({ member: dev, A, B: { ...B, environmentId: B2 } }),
	);
}
await finish();
