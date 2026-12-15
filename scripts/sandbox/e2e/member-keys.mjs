// Personal API keys for members, end to end: the owner's Manage access
// switch in a real browser, a member creating a key on the Profile page, and
// that key over tRPC, REST and MCP, through switch-off, suspension and back.
//
//   PLAYWRIGHT=<dir with playwright-core> CHROME=<chrome.exe> SHOTS=<dir> \
//   sandbox.sh exec -- node scripts/sandbox/e2e/member-keys.mjs
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { auth, base, runChecks, signInOwner, sql, trpc } from "./lib.mjs";

const pwRequire = createRequire(path.join(process.env.PLAYWRIGHT, "x.js"));
const { chromium } = pwRequire("playwright-core");
const shots = process.env.SHOTS;
mkdirSync(shots, { recursive: true });

const owner = await signInOwner();
const { check, finish } = runChecks();
const password = "Sandbox-pass-123";
const q = (procedure, input, cookie) => trpc(procedure, input, cookie, "query");
const ok = (r) => {
	assert.ok(r.ok, r.error);
	return r.data;
};

const [{ organizationId: orgId }] = await sql`
	select m.organization_id as "organizationId" from member m
	join "user" u on u.id = m.user_id
	where u.email = 'owner@sandbox.test' and m.role = 'owner'`;

ok(await trpc("access.setEnabled", { enabled: true }, owner));

const mkProject = async (name) => {
	const [found] = await sql`
		select p."projectId", a."applicationId" from project p
		join environment e on e."projectId" = p."projectId"
		join application a on a."environmentId" = e."environmentId"
		where p.name = ${name} and p."organizationId" = ${orgId} limit 1`;
	if (found) return found;
	const p = ok(await trpc("project.create", { name }, owner));
	const projectId = p.project?.projectId ?? p.projectId;
	const one = ok(await q("project.one", { projectId }, owner));
	const environmentId = one.environments[0].environmentId;
	const app = ok(
		await trpc(
			"application.create",
			{ name: `${name}-app`, environmentId },
			owner,
		),
	);
	ok(
		await trpc(
			"application.saveEnvironment",
			{
				applicationId: app.applicationId,
				env: `TOKEN=${name}-secret-value`,
				buildArgs: null,
				buildSecrets: null,
				createEnvFile: false,
			},
			owner,
		),
	);
	return { projectId, applicationId: app.applicationId };
};
const A = await mkProject("project-a");
const B = await mkProject("project-b");

const addUser = async (email, name, role) => {
	const [exists] = await sql`select id from "user" where email = ${email}`;
	if (!exists)
		ok(
			await trpc(
				"user.createUserWithCredentials",
				{ email, password, role },
				owner,
			),
		);
	await sql`update "user" set "firstName" = ${name} where email = ${email}`;
	const [row] = await sql`
		select m.id as "memberId", u.id as "userId" from member m
		join "user" u on u.id = m.user_id where u.email = ${email}`;
	return { email, ...row };
};
const reg = await addUser("reg.member@sandbox.test", "Reg Member", "member");
const admin = await addUser(
	"admin.person@sandbox.test",
	"Admin Person",
	"admin",
);

// Mirrors s.khan on saits-build: a member row whose user never registered
// and whose invitation is still pending.
const samId = "sam-member-user";
const samMemberId = "sam-member-row";
await sql`insert into "user" (id, "firstName", "lastName", email, email_verified, "isRegistered", "expirationDate", "createdAt", created_at, updated_at)
	values (${samId}, 'Sam', 'Member', 'sam.member@sandbox.test', false, false, now()::text, now()::text, now(), now())
	on conflict do nothing`;
await sql`insert into member (id, organization_id, user_id, role, created_at)
	values (${samMemberId}, ${orgId}, ${samId}, 'member', now()) on conflict do nothing`;
const [{ ownerUser }] =
	await sql`select id as "ownerUser" from "user" where email = 'owner@sandbox.test'`;
await sql`insert into invitation (id, organization_id, email, role, status, expires_at, inviter_id)
	values ('sam-invite', ${orgId}, 'sam.member@sandbox.test', 'member', 'pending', now() + interval '7 days', ${ownerUser})
	on conflict do nothing`;

for (const userId of [reg.userId, samId]) {
	// Ignores "already granted" on a re-run.
	await trpc(
		"access.bindings.create",
		{
			subjectType: "user",
			subjectId: userId,
			role: "project-admin",
			scopeType: "project",
			scopeId: A.projectId,
		},
		owner,
	);
}

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const consoleErrors = [];
const login = async (email) => {
	const context = await browser.newContext({
		viewport: { width: 1400, height: 900 },
	});
	const page = await context.newPage();
	page.on(
		"console",
		(m) => m.type() === "error" && consoleErrors.push(`${email}: ${m.text()}`),
	);
	page.on("pageerror", (e) => consoleErrors.push(`${email}: ${e.message}`));
	await page.goto(`${base}/`);
	// Dev mode hydrates slowly; a click before that submits the form natively.
	await page.waitForLoadState("networkidle");
	await page.waitForTimeout(3000);
	await page.getByPlaceholder("john@example.com").fill(email);
	await page.getByPlaceholder("Enter your password").fill(password);
	await page.locator('button[type="submit"]').first().click();
	await page.waitForURL(/dashboard/, { timeout: 60_000 });
	return page;
};

const ownerPage = await login("owner@sandbox.test");
const openAccess = async (email) => {
	await ownerPage.goto(`${base}/dashboard/settings/users`);
	const row = ownerPage.locator("tr", { hasText: email });
	await row.waitFor({ timeout: 60_000 });
	await row.getByRole("button", { name: "Member actions" }).click();
	await ownerPage.getByRole("menuitem", { name: /Manage access/ }).click();
	const sheet = ownerPage.getByRole("dialog");
	await sheet.waitFor();
	await sheet.getByText(/organization role/).waitFor();
	// The switch waits for access.status; give it the same time a person would.
	await ownerPage.waitForTimeout(1500);
	return sheet;
};

const results = {};
await check("members table renders", async () => {
	await ownerPage.goto(`${base}/dashboard/settings/users`);
	await ownerPage
		.locator("tr", { hasText: reg.email })
		.waitFor({ timeout: 60_000 });
	await ownerPage.screenshot({
		path: `${shots}/01-members-table.png`,
		fullPage: true,
	});
});
for (const [label, email, file] of [
	["registered", reg.email, "02-manage-access-registered.png"],
	[
		"unregistered",
		"sam.member@sandbox.test",
		"03-manage-access-unregistered.png",
	],
]) {
	await check(`switch shows for the ${label} member`, async () => {
		const sheet = await openAccess(email);
		await ownerPage.screenshot({ path: `${shots}/${file}` });
		results[label] = await sheet.getByText("Personal API keys").isVisible();
		assert.ok(results[label], "Personal API keys switch is missing");
		await ownerPage.keyboard.press("Escape");
	});
}

const memberPage = await login(reg.email);
let key = "";
await check("member creates a key on the Profile page", async () => {
	await memberPage.goto(`${base}/dashboard/settings/profile`);
	await memberPage
		.getByText("Connect a coding agent")
		.waitFor({ timeout: 60_000 });
	await memberPage.getByRole("button", { name: "Generate new key" }).click();
	await memberPage.getByPlaceholder("My API key").fill("laptop agent");
	const orgSelect = memberPage
		.getByRole("combobox")
		.filter({ hasText: "Select organization" });
	if (await orgSelect.count()) {
		await orgSelect.click();
		await memberPage.getByRole("option").first().click();
	}
	await memberPage
		.getByRole("button", { name: "Generate", exact: true })
		.click();
	const editor = memberPage.locator(".cm-content");
	await editor.waitFor({ timeout: 30_000 });
	key = (await editor.innerText()).trim();
	assert.ok(key.length > 20, "no key shown");
	await memberPage.screenshot({ path: `${shots}/04-key-created.png` });
	await memberPage.keyboard.press("Escape");
	await memberPage.reload();
	const box = memberPage.getByText("Connect a coding agent").locator("../..");
	await box.waitFor();
	await box.scrollIntoViewIfNeeded();
	await box.screenshot({ path: `${shots}/05-connect-agent.png` });
	const text = await box.innerText();
	assert.match(text, new RegExp(`${base.replace(/[.:/]/g, "\\$&")}/api/mcp`));
	assert.ok(!text.includes(key), "the key must not appear again");
});

const withKey = async (k, procedure, input, kind = "query") => {
	const url =
		kind === "query"
			? `${base}/api/trpc/${procedure}?input=${encodeURIComponent(JSON.stringify({ json: input ?? null }))}`
			: `${base}/api/trpc/${procedure}`;
	const res = await fetch(url, {
		method: kind === "query" ? "GET" : "POST",
		headers: { "content-type": "application/json", "x-api-key": k },
		body:
			kind === "query" ? undefined : JSON.stringify({ json: input ?? null }),
	});
	const body = await res.json().catch(() => ({}));
	return body.error
		? { ok: false, status: res.status, error: body.error.json?.message ?? "" }
		: { ok: true, status: res.status, data: body.result?.data?.json };
};
const rest = async (k, procedure, params) => {
	const res = await fetch(
		`${base}/api/${procedure}?${new URLSearchParams(params)}`,
		{ headers: { "x-api-key": k } },
	);
	return { status: res.status, body: await res.text() };
};
let rpcId = 0;
const mcp = async (k, method, params) => {
	const res = await fetch(`${base}/api/mcp`, {
		method: "POST",
		headers: { "content-type": "application/json", "x-api-key": k },
		body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
	});
	return { status: res.status, json: await res.json().catch(() => null) };
};

await check("tRPC: project A service readable, values masked", async () => {
	const r = await withKey(key, "application.one", {
		applicationId: A.applicationId,
	});
	assert.ok(r.ok, r.error);
	assert.match(r.data.env, /TOKEN=/);
	assert.ok(!JSON.stringify(r.data).includes("project-a-secret-value"));
});
await check("tRPC: project B service refused", async () => {
	const r = await withKey(key, "application.one", {
		applicationId: B.applicationId,
	});
	assert.equal(r.ok, false);
});
await check("REST: project A ok, project B refused", async () => {
	const a = await rest(key, "application.one", {
		applicationId: A.applicationId,
	});
	assert.equal(a.status, 200, a.body.slice(0, 200));
	assert.ok(!a.body.includes("project-a-secret-value"));
	const b = await rest(key, "application.one", {
		applicationId: B.applicationId,
	});
	assert.notEqual(b.status, 200);
});
await check("admin areas refused: server.all, settings, access.*", async () => {
	for (const [procedure, kind] of [
		["server.all", "query"],
		["settings.reloadServer", "mutation"],
		["settings.getWebServerSettings", "query"],
		["access.members.list", "query"],
		["access.status", "query"],
		["access.setEnabled", "mutation"],
	]) {
		const r = await withKey(
			key,
			procedure,
			procedure === "access.setEnabled" ? { enabled: false } : null,
			kind,
		);
		results[procedure] = r.ok ? "allowed" : `refused ${r.status}`;
	}
	for (const p of [
		"server.all",
		"settings.reloadServer",
		"access.members.list",
		"access.setEnabled",
	]) {
		assert.notEqual(results[p], "allowed", `${p} was allowed`);
	}
});

await check(
	"MCP: initialize, tools/list, read A ok, read B refused",
	async () => {
		const init = await mcp(key, "initialize", {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "e2e", version: "1" },
		});
		assert.equal(init.status, 200);
		assert.equal(init.json.result.serverInfo.name, "dokploy");
		const list = await mcp(key, "tools/list", {});
		assert.ok(list.json.result.tools.length > 10);
		const a = await mcp(key, "tools/call", {
			name: "get_application",
			arguments: { applicationId: A.applicationId },
		});
		assert.equal(
			a.json.result.isError,
			false,
			a.json.result.content?.[0]?.text,
		);
		assert.ok(
			!a.json.result.content[0].text.includes("project-a-secret-value"),
		);
		const b = await mcp(key, "tools/call", {
			name: "get_application",
			arguments: { applicationId: B.applicationId },
		});
		assert.equal(b.json.result.isError, true);
	},
);

const flip = async (file) => {
	const sheet = await openAccess(reg.email);
	await sheet.getByRole("switch").first().click();
	await ownerPage.waitForTimeout(1500);
	await ownerPage.screenshot({ path: `${shots}/${file}` });
	await ownerPage.keyboard.press("Escape");
};
await check(
	"switched off in the UI: key gets 401 at once, back on works",
	async () => {
		await flip("06-switch-off.png");
		assert.equal((await mcp(key, "ping", {})).status, 401);
		assert.equal((await withKey(key, "project.all", null)).status, 401);
		await flip("07-switch-on.png");
		assert.equal((await mcp(key, "ping", {})).status, 200);
		assert.ok((await withKey(key, "project.all", null)).ok);
	},
);
await check("suspended: 401, reactivated: works", async () => {
	ok(await trpc("access.members.suspend", { userId: reg.userId }, owner));
	assert.equal((await mcp(key, "ping", {})).status, 401);
	ok(await trpc("access.members.reactivate", { userId: reg.userId }, owner));
	assert.equal((await mcp(key, "ping", {})).status, 200);
});
await check("an admin's key and an agent's key still work", async () => {
	const r = await auth("/sign-in/email", { email: admin.email, password });
	const adminKey = ok(
		await trpc(
			"user.createApiKey",
			{ name: "admin key", metadata: { organizationId: orgId } },
			r.cookie,
		),
	).key;
	assert.ok((await withKey(adminKey, "server.all", null)).ok);
	const agent = ok(
		await trpc(
			"agents.create",
			{ name: "E2E agent", description: "e2e", role: "admin" },
			owner,
		),
	);
	const agentKey = ok(
		await trpc(
			"agents.createKey",
			{
				agentId: agent.id,
				name: "e2e",
				expiresInDays: 1,
				policy: {
					readOnly: true,
					allow: [],
					ipAllowList: [],
					approvalMode: "destructive",
				},
			},
			owner,
		),
	).key;
	assert.ok((await withKey(agentKey, "project.all", null)).ok);
	assert.equal((await mcp(agentKey, "ping", {})).status, 200);
});

await browser.close();
console.log(
	JSON.stringify(
		{
			results,
			key: key ? "<created>" : null,
			consoleErrors: consoleErrors.slice(0, 20),
		},
		null,
		2,
	),
);
if (process.env.KEY_FILE) {
	(await import("node:fs")).writeFileSync(process.env.KEY_FILE, key);
}
await finish();
