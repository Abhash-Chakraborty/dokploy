// Sign-in recovery end to end: resetting a member's two-factor, a password
// reset link they use, signing them out, removing a member deletes an account
// left in no organization, a leftover account found through an invitation,
// and the startup repair for members removed before this existed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { auth, runChecks, signInOwner, sql, trpc } from "./lib.mjs";

const owner = await signInOwner();
const { check, finish } = runChecks();
const suffix = Date.now().toString(36);
const password = "Sandbox-pass-123";
const q = (procedure, input, cookie) => trpc(procedure, input, cookie, "query");

const [{ organizationId: orgId }] = await sql`
	select m.organization_id as "organizationId"
	from "user" u join member m on m.user_id = u.id
	where u.email = 'owner@sandbox.test' and m.role = 'owner'`;

// Sign-in allows 10 tries a minute, so wait the window out instead of failing.
const signIn = async (email, pass = password) => {
	for (;;) {
		const r = await auth("/sign-in/email", { email, password: pass });
		if (r.status !== 429) return r.status === 200 ? r.cookie : null;
		await new Promise((done) => setTimeout(done, 61_000));
	}
};

const addMember = async (label) => {
	const email = `${label}-${suffix}@sandbox.test`;
	const created = await trpc(
		"user.createUserWithCredentials",
		{ email, password, role: "member" },
		owner,
	);
	assert.ok(created.ok, created.error);
	const [row] = await sql`
		select m.id as "memberId", u.id as "userId" from member m
		join "user" u on u.id = m.user_id
		where u.email = ${email} and m.organization_id = ${orgId}`;
	return { email, ...row };
};

const giveTwoFactor = async (userId) => {
	await sql`insert into two_factor (id, secret, backup_codes, user_id)
		values (${`tf-${userId}`}, 'secret', 'codes', ${userId})`;
	await sql`update "user" set two_factor_enabled = true where id = ${userId}`;
};

const invite = async (email) => {
	const r = await trpc(
		"organization.inviteMember",
		{ email, role: "member" },
		owner,
	);
	assert.ok(r.ok, r.error);
	const [row] = await sql`select id from invitation
		where email = ${email} and status = 'pending' order by expires_at desc limit 1`;
	return row.id;
};

const created = [];
try {
	const dev = await addMember("tfa");
	created.push(dev);

	await check("the owner resets a member's two-factor", async () => {
		await giveTwoFactor(dev.userId);
		await signIn(dev.email);
		const listed = (await q("access.members.list", null, owner)).data.find(
			(m) => m.memberId === dev.memberId,
		);
		assert.equal(listed.user.twoFactorEnabled, true);
		const r = await trpc(
			"access.members.resetTwoFactor",
			{ memberId: dev.memberId, passkeys: true },
			owner,
		);
		assert.ok(r.ok, r.error);
		assert.equal(r.data.authenticator, true);
		const [state] = await sql`select two_factor_enabled as on,
			(select count(*)::int from two_factor where user_id = ${dev.userId}) as totp,
			(select count(*)::int from session where user_id = ${dev.userId}) as sessions
			from "user" where id = ${dev.userId}`;
		assert.deepEqual(state, { on: false, totp: 0, sessions: 0 });
		assert.ok(await signIn(dev.email), "password sign-in works again");
	});

	await check("a password reset link sets a new password", async () => {
		const r = await trpc(
			"access.members.passwordResetLink",
			{ memberId: dev.memberId, signOut: true },
			owner,
		);
		assert.ok(r.ok, r.error);
		const [{ n }] =
			await sql`select count(*)::int as n from session where user_id = ${dev.userId}`;
		assert.equal(n, 0, "signed out everywhere");
		const reset = await auth("/reset-password", {
			token: r.data.token,
			newPassword: "Another-pass-456",
		});
		assert.equal(reset.status, 200, reset.text);
		assert.equal(await signIn(dev.email), null, "old password stops working");
		assert.ok(await signIn(dev.email, "Another-pass-456"));
		const again = await auth("/reset-password", {
			token: r.data.token,
			newPassword: "Third-pass-789",
		});
		assert.notEqual(again.status, 200, "the link works only once");
	});

	await check("sign out everywhere ends their sessions", async () => {
		await signIn(dev.email, "Another-pass-456");
		const r = await trpc(
			"access.members.signOutEverywhere",
			{ memberId: dev.memberId },
			owner,
		);
		assert.ok(r.ok, r.error);
		assert.ok(r.data.sessions >= 1);
	});

	await check("a member cannot reset someone's sign-in", async () => {
		const other = await addMember("peer");
		created.push(other);
		const cookie = await signIn(other.email);
		const r = await trpc(
			"access.members.resetTwoFactor",
			{ memberId: dev.memberId, passkeys: false },
			cookie,
		);
		assert.equal(r.ok, false);
		const link = await trpc(
			"access.members.passwordResetLink",
			{ memberId: dev.memberId, signOut: false },
			cookie,
		);
		assert.equal(link.ok, false);
	});

	await check(
		"removing a member in no other organization deletes the account, and a new invite registers fresh",
		async () => {
			const r = await trpc(
				"access.members.remove",
				{ memberId: dev.memberId },
				owner,
			);
			assert.ok(r.ok, r.error);
			assert.equal(r.data.accountDeleted, true, r.data.accountError);
			const [gone] = await sql`select id from "user" where id = ${dev.userId}`;
			assert.equal(gone, undefined);
			const token = await invite(dev.email);
			const page = await q("user.getUserByToken", { token }, "");
			assert.ok(page.ok, page.error);
			assert.equal(page.data.userAlreadyExists, false);
		},
	);

	await check(
		"a leftover account shows on its invitation and can be deleted from there",
		async () => {
			const old = await addMember("leftover");
			// Removed the way older versions did: only the membership went.
			await sql`delete from member where id = ${old.memberId}`;
			const token = await invite(old.email);
			const list = await q("organization.allInvitations", null, owner);
			assert.ok(list.ok, list.error);
			assert.equal(list.data.find((i) => i.id === token)?.account, "leftover");
			const reset = await trpc(
				"access.members.leftoverAccount",
				{ invitationId: token, action: "reset" },
				owner,
			);
			assert.ok(reset.ok, reset.error);
			assert.ok(reset.data.token);
			const del = await trpc(
				"access.members.leftoverAccount",
				{ invitationId: token, action: "delete" },
				owner,
			);
			assert.ok(del.ok, del.error);
			const [gone] = await sql`select id from "user" where id = ${old.userId}`;
			assert.equal(gone, undefined);
			const [kept] = await sql`select id from invitation where id = ${token}`;
			assert.ok(kept, "the invitation survives");
		},
	);

	await check(
		"an existing account signs in from the invite and is brought back to accept it",
		async () => {
			const email = `joiner-${suffix}@sandbox.test`;
			const made = await trpc(
				"user.createUserWithCredentials",
				{ email, password, role: "member" },
				owner,
			);
			assert.ok(made.ok, made.error);
			const [row] = await sql`select u.id as "userId", m.id as "memberId"
				from "user" u join member m on m.user_id = u.id where u.email = ${email}`;
			created.push({ email, ...row });
			await sql`delete from member where id = ${row.memberId}`;
			const token = await invite(email);
			const res = await fetch(
				`${process.env.BETTER_AUTH_URL}/invitation?token=${token}`,
			);
			assert.ok(res.ok);
			const cookie = await signIn(email);
			assert.ok(cookie);
			const page = await fetch(
				`${process.env.BETTER_AUTH_URL}/?invitation=${token}`,
				{ headers: { cookie }, redirect: "manual" },
			);
			const location = page.headers.get("location") ?? (await page.text());
			assert.match(location, new RegExp(`accept-invitation/${token}`));
			const accepted = await auth(
				"/organization/accept-invitation",
				{ invitationId: token },
				cookie,
			);
			assert.equal(accepted.status, 200, accepted.text);
			const [joined] = await sql`select id from member
				where user_id = ${row.userId} and organization_id = ${orgId}`;
			assert.ok(joined);
		},
	);

	await check(
		"the startup repair cleans up members removed by older versions",
		async () => {
			const stale = await addMember("stale");
			await sql`delete from member where id = ${stale.memberId}`;
			// Grants that outlived their membership before the cleanup trigger existed.
			await sql`insert into abhash_role_binding
				(id, organization_id, subject_type, subject_id, role, scope_type, scope_id, source)
				values (${`rb-${suffix}`}, ${orgId}, 'user', ${stale.userId}, 'viewer', 'organization', '', 'manual')`;
			await sql`update "user" set created_at = now() - interval '2 hours' where id = ${stale.userId}`;
			const fresh = await addMember("fresh");
			await sql`delete from member where id = ${fresh.memberId}`;
			created.push(fresh);
			const appDir = fileURLToPath(
				new URL("../../../apps/dokploy/", import.meta.url),
			);
			const run = spawnSync(
				"pnpm",
				[
					"exec",
					"tsx",
					"-e",
					'import("@dokploy/server/services/abhash/account-recovery").then(async (m) => { console.log(JSON.stringify(await m.repairRemovedMembers())); process.exit(0); })',
				],
				{
					cwd: appDir,
					env: {
						...process.env,
						DATABASE_URL: process.env.SANDBOX_DATABASE_URL,
					},
					encoding: "utf8",
				},
			);
			assert.equal(run.status, 0, run.stderr);
			const result = JSON.parse(run.stdout.trim().split("\n").pop());
			assert.ok(result.accountsDeleted >= 1, run.stdout);
			assert.ok(result.grantsRemoved >= 1, run.stdout);
			const [gone] =
				await sql`select id from "user" where id = ${stale.userId}`;
			assert.equal(gone, undefined, "the stale account went");
			const [kept] =
				await sql`select id from "user" where id = ${fresh.userId}`;
			assert.ok(kept, "an account under an hour old is left alone");
			const [binding] =
				await sql`select id from abhash_role_binding where id = ${`rb-${suffix}`}`;
			assert.equal(binding, undefined);
		},
	);
} finally {
	await sql`delete from invitation where email like ${`%-${suffix}@sandbox.test`}`;
	for (const person of created) {
		await sql`delete from "user" where id = ${person.userId}`;
	}
	await sql.end();
}
finish();
