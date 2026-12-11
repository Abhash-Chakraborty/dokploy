import { describe, expect, it } from "vitest";
import {
	createMenuForAuthUser,
	type EnabledOpts,
	isActiveRoute,
} from "~/components/layouts/nav-menu";

const allow = new Proxy(
	{},
	{ get: () => new Proxy({}, { get: () => true }) },
) as NonNullable<EnabledOpts["permissions"]>;
const deny = new Proxy(
	{},
	{ get: () => new Proxy({}, { get: () => false }) },
) as NonNullable<EnabledOpts["permissions"]>;

const owner = { role: "owner" } as NonNullable<EnabledOpts["auth"]>;
const member = { role: "member" } as NonNullable<EnabledOpts["auth"]>;

describe("createMenuForAuthUser", () => {
	it("gives an owner the short sidebar", () => {
		const menu = createMenuForAuthUser({
			auth: owner,
			permissions: allow,
			isCloud: false,
		});
		expect(menu.home.map((item) => item.title)).toEqual([
			"Home",
			"Projects",
			"Repositories",
			"Deployments",
			"Logs",
			"Backups",
			"Schedules",
			"Servers",
			"Vault",
			"Settings",
		]);
		expect(menu.settings.map((group) => group.title)).toEqual([
			"Account",
			"Organization",
			"Platform",
			"Networking",
			"Integrations",
		]);
		const settings = menu.settings.flatMap((group) => group.items);
		expect(settings.some((item) => item.url.endsWith("/log-drains"))).toBe(
			false,
		);
		expect(settings.some((item) => item.url.endsWith("/license"))).toBe(false);
	});

	it("points Servers at the first server page the person may open", () => {
		const permissions = new Proxy(
			{},
			{
				get: (_, area) => new Proxy({}, { get: () => area === "docker" }),
			},
		) as NonNullable<EnabledOpts["permissions"]>;
		const menu = createMenuForAuthUser({
			auth: member,
			permissions,
			isCloud: false,
		});
		expect(menu.servers.map((item) => item.title)).toEqual([
			"Health",
			"Requests",
			"Docker",
		]);
		expect(menu.home.find((item) => item.title === "Servers")?.url).toBe(
			"/dashboard/system-health",
		);
	});

	it("drops Servers when no server page is allowed", () => {
		const menu = createMenuForAuthUser({
			auth: member,
			permissions: deny,
			isCloud: true,
		});
		expect(menu.home.map((item) => item.title)).toEqual([
			"Home",
			"Projects",
			"Settings",
		]);
		expect(menu.servers).toEqual([]);
	});
});

describe("isActiveRoute", () => {
	it("matches the page and its children only", () => {
		expect(isActiveRoute("/dashboard/docker", "/dashboard/docker")).toBe(true);
		expect(isActiveRoute("/dashboard/docker", "/dashboard/docker/x")).toBe(
			true,
		);
		expect(isActiveRoute("/dashboard/docker", "/dashboard/dockerfile")).toBe(
			false,
		);
	});
});
