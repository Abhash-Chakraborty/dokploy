import { connect } from "node:net";
import { asc, eq, isNotNull } from "drizzle-orm";
import { IS_CLOUD } from "../../../constants";
import { db } from "../../../db";
import {
	abhashServerBaseline,
	abhashServerFirewall,
	type BaselineDrift,
	type BaselinePiece,
	type BaselineResult,
	type BaselineStep,
	type KeptPort,
	mariadb,
	mongo,
	mysql,
	organization,
	postgres,
	redis,
	server,
} from "../../../db/schema";
import { execAsync } from "../../../utils/process/execAsync";
import { getWebServerSettings } from "../../web-server-settings";
import {
	contextFor,
	ensureFirewallRow,
	ROLLBACK_SECONDS,
} from "../firewall/apply";
import { isCidr } from "../firewall/cidr";
import {
	type CompiledRule,
	compileRules,
	keptRules,
	wouldLockOut,
} from "../firewall/compile";
import { type RenderedFirewall, render } from "../firewall/render";
import { getSetting, setSetting } from "../flags";
import { meshRangesFor } from "../mesh/service";
import { sendFactsNotification } from "../notify";
import { getPlatformDefaults } from "../platform-defaults";
import { quoteForShell } from "../ssh/elevate";
import { closeConnection, execPooled } from "../ssh/pool";
import { asRoot } from "../ssh/root";
import { emitEvent } from "../webhooks";
import {
	type BaselineExpectation,
	compareDrift,
	computeKept,
	hostRules,
	mergeKept,
	meshSubnetOf,
	pieceLabel,
	resultStatus,
} from "./plan";
import {
	baselineConfirmScript,
	baselineScript,
	type Discovery,
	discoveryScript,
	inspectBaselineScript,
	PIECES,
	parseDiscovery,
	parseInspect,
	parseSteps,
	SYSCTL_CONTENT,
	sha256,
	sshdDropIn,
} from "./scripts";

/** Raise this when the baseline changes; servers below it get it again on startup. */
export const BASELINE_VERSION = 1;
export const HOST = "host";

export type BaselineSettings = {
	auto: boolean;
	/** HH:MM, or null for no automatic reboots. */
	rebootWindow: string | null;
};

export const DEFAULT_BASELINE_SETTINGS: BaselineSettings = {
	auto: true,
	rebootWindow: null,
};

const settingsKey = (organizationId: string) =>
	`baseline.settings.${organizationId}`;
const reportKey = (organizationId: string) =>
	`baseline.report.${organizationId}`;

export const getBaselineSettings = async (
	organizationId: string,
): Promise<BaselineSettings> => ({
	...DEFAULT_BASELINE_SETTINGS,
	...(await getSetting<Partial<BaselineSettings> | null>(
		settingsKey(organizationId),
		null,
	)),
});

export const setBaselineSettings = async (
	organizationId: string,
	settings: BaselineSettings,
	userId?: string,
) => {
	await setSetting(settingsKey(organizationId), settings, userId);
	return getBaselineSettings(organizationId);
};

export type BaselineReportEntry = {
	target: string;
	name: string;
	status: "applied" | "partial" | "failed" | "skipped";
	steps: BaselineStep[];
	kept: KeptPort[];
	passwordLogins: number;
	reason: string | null;
};

export type BaselineReport = { at: string; entries: BaselineReportEntry[] };

export const getBaselineReport = (organizationId: string) =>
	getSetting<BaselineReport | null>(reportKey(organizationId), null);

/** The organization the Dokploy host belongs to: the first one created. */
export const hostOrganizationId = async () =>
	(
		await db.query.organization.findFirst({
			orderBy: [asc(organization.createdAt)],
			columns: { id: true },
		})
	)?.id ?? null;

export const ensureBaselineRow = async (
	target: string,
	organizationId: string,
) => {
	await db
		.insert(abhashServerBaseline)
		.values({
			target,
			organizationId,
			serverId: target === HOST ? null : target,
		})
		.onConflictDoNothing();
	const row = await db.query.abhashServerBaseline.findFirst({
		where: eq(abhashServerBaseline.target, target),
	});
	if (!row) throw new Error("Couldn't create the baseline record");
	return row;
};

type Exec = { stdout: string; stderr: string; exitCode: number };

type Runner = {
	run: (script: string, marker: string) => Promise<Exec>;
	/** Over a fresh connection, after checking the way in still works. */
	confirm: () => Promise<string | null>;
};

const remoteRunner = (serverId: string): Runner => ({
	run: (script, marker) =>
		execPooled(serverId, asRoot(script, marker), { timeoutMs: 15 * 60_000 }),
	confirm: async () => {
		// A brand-new connection: if the change broke SSH this fails, and the
		// rollback the server armed puts everything back.
		closeConnection(serverId);
		try {
			const result = await execPooled(
				serverId,
				asRoot(baselineConfirmScript(), "DOKPLOY_CONFIRM"),
				{ timeoutMs: 30_000 },
			);
			return result.stdout.includes("CONFIRMED")
				? null
				: "The server didn't confirm";
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	},
});

/**
 * Dokploy runs in a container on its host, so host steps run in a throwaway
 * privileged container, as system tidy does. It joins the host's network so
 * iptables and sysctl change the host and not the container, and enters the
 * host's namespaces with nsenter when the host has it, so systemctl works.
 */
export const hostCommand = (
	helperImage: string,
	script: string,
	marker: string,
) =>
	[
		`docker run --rm -i --privileged --pid=host --network=host --label com.abhash.baseline=1 -v /:/host --entrypoint chroot ${quoteForShell(helperImage)} /host sh -c ${quoteForShell("if command -v nsenter >/dev/null 2>&1; then exec nsenter -t 1 -m -u -i -n -p -- sh -s; else exec sh -s; fi")} <<'${marker}'`,
		"DOKPLOY_HOST_HELPER=1",
		script,
		marker,
	].join("\n");

const execHost = async (script: string, marker: string): Promise<Exec> => {
	const { helperImage } = await getPlatformDefaults();
	try {
		const result = await execAsync(hostCommand(helperImage, script, marker), {
			maxBuffer: 16 * 1024 * 1024,
		});
		return { ...result, exitCode: 0 };
	} catch (error) {
		const failed = error as {
			stdout?: string;
			stderr?: string;
			message?: string;
		};
		return {
			stdout: failed.stdout ?? "",
			stderr: failed.stderr || failed.message || String(error),
			exitCode: 1,
		};
	}
};

export const probeTcp = (host: string, port: number, timeoutMs = 5_000) =>
	new Promise<boolean>((resolve) => {
		const socket = connect({ host, port });
		const done = (ok: boolean) => {
			socket.destroy();
			resolve(ok);
		};
		socket.setTimeout(timeoutMs, () => done(false));
		socket.once("connect", () => done(true));
		socket.once("error", () => done(false));
	});

/**
 * A port counts as lost only when every address that answered on it before
 * stopped answering. Closing the public address on purpose while the mesh
 * address still answers is the baseline doing its job, not a lockout.
 */
export const lostPorts = (
	probed: { host: string; port: number }[],
	before: boolean[],
	after: boolean[],
) => {
	const lost: { host: string; port: number }[] = [];
	for (const port of new Set(probed.map((check) => check.port))) {
		const answered = probed.flatMap((check, i) =>
			check.port === port && before[i] ? [i] : [],
		);
		if (answered.length > 0 && !answered.some((i) => after[i])) {
			for (const i of answered) {
				const check = probed[i];
				if (check) lost.push(check);
			}
		}
	}
	return lost;
};

/**
 * What the host must still answer on after a change. With a mesh the
 * baseline allows SSH from the mesh only, on purpose. This container talks
 * to the host from a Docker bridge address, which is neither the mesh nor
 * the outside world, so an SSH probe from here would only prove the rule
 * works. SSH is checked from the container only when there is no mesh.
 */
export const hostReachChecks = (input: {
	serverIp: string | null;
	meshIp: string | null;
	webPort: number;
	sshPort: number;
}) =>
	[...new Set([input.serverIp, input.meshIp])]
		.filter((host): host is string => Boolean(host))
		.flatMap((host) => [
			{ host, port: input.webPort },
			...(input.meshIp ? [] : [{ host, port: input.sshPort }]),
		]);

/**
 * On the host the way in is Dokploy's own web port and SSH. Only what
 * answered before the change has to answer after it; a check that never
 * worked from inside the container (no hairpin NAT) proves nothing.
 */
const hostRunner = (checks: () => { host: string; port: number }[]): Runner => {
	let before: boolean[] = [];
	let probed: { host: string; port: number }[] = [];
	return {
		run: async (script, marker) => {
			probed = checks();
			before = await Promise.all(
				probed.map((check) => probeTcp(check.host, check.port)),
			);
			return execHost(script, marker);
		},
		confirm: async () => {
			const after = await Promise.all(
				probed.map((check) => probeTcp(check.host, check.port)),
			);
			const lost = lostPorts(probed, before, after);
			if (lost.length > 0) {
				return `Couldn't reach ${lost.map((check) => `${check.host}:${check.port}`).join(" and ")} afterwards`;
			}
			const confirmed = await execHost(
				baselineConfirmScript(),
				"DOKPLOY_CONFIRM",
			);
			return confirmed.stdout.includes("CONFIRMED")
				? null
				: "The host didn't confirm";
		},
	};
};

const running = new Set<string>();

type Prepared = {
	runner: Runner;
	discovery: Discovery;
	rules: CompiledRule[];
	lockout: string | null;
	sshPort: number;
	ignore: string[];
};

const compileFor = async (
	target: string,
	organizationId: string,
	discovery: Discovery,
	kept: KeptPort[],
) => {
	if (target === HOST) {
		const meshSubnet = meshSubnetOf(discovery.meshIp);
		const sshPort = discovery.sshPort ?? 22;
		const [servers, peers, ranges] = await Promise.all([
			db.query.server.findMany({
				where: eq(server.organizationId, organizationId),
				columns: { ipAddress: true },
			}),
			db.query.abhashServerMesh.findMany({ columns: { meshIp: true } }),
			meshRangesFor(organizationId).catch(() => []),
		]);
		// Ports kept open "mesh only" were found with the organization's
		// network ranges, so they are allowed from those same ranges.
		const meshSubnets = [
			...new Set(
				[meshSubnet, ...ranges].filter((range): range is string => !!range),
			),
		];
		const swarmPeers = [
			...new Set(
				[
					...servers.map((row) => row.ipAddress),
					...peers.map((row) => row.meshIp),
				].filter((address): address is string => !!address && isCidr(address)),
			),
		];
		return {
			rules: [
				...keptRules(kept, { meshSubnet, meshSubnets, sshPort }),
				...hostRules({ sshPort, meshSubnet, swarmPeers }),
			],
			lockout: null,
			sshPort,
			meshSubnet,
		};
	}
	const context = await contextFor(target, organizationId);
	const rules = await compileRules(context);
	return {
		rules,
		lockout: wouldLockOut(rules, context),
		sshPort: discovery.sshPort ?? context.sshPort,
		meshSubnet: context.meshSubnet ?? null,
	};
};

/** The pieces that run for a server: all, minus the ones switched off for it. */
export const activePieces = (
	disabled: BaselinePiece[],
	only?: BaselinePiece[],
) =>
	PIECES.filter(
		(piece) => !disabled.includes(piece) && (!only || only.includes(piece)),
	);

const firewallStep = (steps: BaselineStep[]) =>
	steps.find((step) => step.piece === "firewall");

/**
 * Applies the baseline to one server or the host. The first time, the ports
 * already in use are kept open; after that only the pieces asked for run.
 */
export const applyBaseline = async (
	target: string,
	organizationId: string,
	options: {
		pieces?: BaselinePiece[];
		log?: (line: string) => Promise<void> | void;
	} = {},
): Promise<BaselineResult> => {
	const row = await ensureBaselineRow(target, organizationId);
	if (running.has(target)) {
		throw new Error("The baseline is already being applied to this server");
	}
	running.add(target);
	const log = options.log ?? (() => undefined);
	try {
		if (row.optedOut) {
			throw new Error("This server is opted out of the security baseline");
		}
		await db
			.update(abhashServerBaseline)
			.set({ status: "applying", updatedAt: new Date() })
			.where(eq(abhashServerBaseline.target, target));

		const web = await getWebServerSettings().catch(() => null);
		let hostSshPort = 22;
		let hostMeshIp: string | null = null;
		const runner =
			target === HOST
				? hostRunner(() =>
						hostReachChecks({
							serverIp: web?.serverIp ?? null,
							meshIp: hostMeshIp,
							webPort: Number(process.env.PORT) || 3000,
							sshPort: hostSshPort,
						}),
					)
				: remoteRunner(target);

		await log("Reading what is open and in use");
		const probe = await runner.run(discoveryScript(), "DOKPLOY_DISCOVER");
		if (probe.exitCode !== 0 && !probe.stdout.includes("PM=")) {
			throw new Error(
				`Couldn't read the server: ${(probe.stderr || probe.stdout).slice(0, 300)}`,
			);
		}
		const discovery = parseDiscovery(probe.stdout);
		hostSshPort = discovery.sshPort ?? 22;
		hostMeshIp = discovery.meshIp;
		// Until an apply has gone through, every attempt looks for ports in use
		// again: a first try that failed or rolled back must not make the next
		// one close what the first would have kept.
		const firstPass = !row.appliedAt;
		let kept = row.keptPorts;
		if (firstPass) {
			const initial = await compileFor(target, organizationId, discovery, kept);
			const found = computeKept(
				discovery,
				initial.rules,
				new Date().toISOString(),
				await meshRangesFor(organizationId).catch(() => []),
			);
			kept = mergeKept(kept, found);
			await db
				.update(abhashServerBaseline)
				.set({ keptPorts: kept, updatedAt: new Date() })
				.where(eq(abhashServerBaseline.target, target));
			if (found.length > 0) {
				await log(
					`Keeping ${found.length} port(s) open that are in use: ${found.map((entry) => `${entry.port}/${entry.protocol}`).join(", ")}`,
				);
			}
		}
		const compiled = await compileFor(target, organizationId, discovery, kept);
		const settings = await getBaselineSettings(organizationId);
		const keepPasswords = discovery.passwordLogins > 0 && !row.passwordOff;
		const pieces = activePieces(row.disabledPieces, options.pieces);
		const skipped: BaselineStep[] = [];
		let rendered: RenderedFirewall | null = null;
		if (pieces.includes("firewall")) {
			if (compiled.lockout) {
				skipped.push({
					piece: "firewall",
					status: "skipped",
					detail: compiled.lockout,
				});
			} else {
				rendered = render(compiled.rules);
			}
		}
		const ignore = [web?.serverIp, compiled.meshSubnet].filter(
			(value): value is string => !!value && isCidr(value),
		);

		await log(`Applying: ${pieces.map(pieceLabel).join(", ")}`);
		const applied = await runner.run(
			baselineScript({
				pieces: pieces.filter(
					(piece) => piece !== "firewall" || rendered !== null,
				),
				rendered,
				keepPasswords,
				sshPort: compiled.sshPort,
				ignore,
				rebootWindow: settings.rebootWindow,
				rollbackSeconds: ROLLBACK_SECONDS,
			}),
			"DOKPLOY_BASELINE",
		);
		const steps = [...skipped, ...parseSteps(applied.stdout)];
		if (!applied.stdout.includes("ARMED")) {
			throw new Error(
				`The baseline didn't start: ${(applied.stderr || applied.stdout).slice(0, 300)}`,
			);
		}

		const refused = await runner.confirm();
		const rolledBack = !!refused;
		if (rolledBack) {
			await log(`Couldn't confirm the server afterwards: ${refused}`);
			for (const step of steps) {
				if (
					(step.piece === "firewall" || step.piece === "ssh") &&
					step.status !== "skipped"
				) {
					step.status = "failed";
					step.detail =
						"Rolled back: Dokploy couldn't reach the server afterwards";
				}
			}
		} else {
			await log("Confirmed over a fresh connection; the rollback is cancelled");
		}

		const ok = (piece: BaselinePiece) =>
			steps.some(
				(step) =>
					step.piece === piece &&
					(step.status === "applied" || step.status === "unchanged"),
			);
		const previous = row.lastResult?.expected;
		const expected: BaselineExpectation = {
			firewallHash: ok("firewall")
				? (rendered?.hash ?? null)
				: (previous?.firewallHash ?? null),
			sshd: ok("ssh")
				? sha256(sshdDropIn(keepPasswords))
				: (previous?.sshd ?? null),
			sysctl: ok("sysctl")
				? sha256(SYSCTL_CONTENT)
				: (previous?.sysctl ?? null),
			fail2ban:
				ok("fail2ban") ||
				(!pieces.includes("fail2ban") && !!previous?.fail2ban),
			updates:
				ok("updates") || (!pieces.includes("updates") && !!previous?.updates),
		};
		const result: BaselineResult = {
			at: new Date().toISOString(),
			steps,
			kept,
			ownRules: discovery.ownRules,
			passwordLogins: discovery.passwordLogins,
			rolledBack,
			error: refused,
			expected,
		};
		const status = resultStatus(steps, rolledBack);
		await db
			.update(abhashServerBaseline)
			.set({
				status,
				lastResult: result,
				version: rolledBack ? row.version : BASELINE_VERSION,
				appliedAt: rolledBack ? row.appliedAt : new Date(),
				updatedAt: new Date(),
			})
			.where(eq(abhashServerBaseline.target, target));

		const firewall = firewallStep(steps);
		if (
			target !== HOST &&
			rendered &&
			!rolledBack &&
			(firewall?.status === "applied" || firewall?.status === "unchanged")
		) {
			await ensureFirewallRow(target, organizationId);
			await db
				.update(abhashServerFirewall)
				.set({
					mode: "enforce",
					appliedHash: rendered.hash,
					appliedAt: new Date(),
					driftedAt: null,
					lastError: null,
					updatedAt: new Date(),
				})
				.where(eq(abhashServerFirewall.serverId, target));
		}
		for (const step of steps) {
			await log(
				`${pieceLabel(step.piece)}: ${step.status}${step.detail ? `, ${step.detail}` : ""}`,
			);
		}
		return result;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		await db
			.update(abhashServerBaseline)
			.set({
				status: row.optedOut ? row.status : "failed",
				lastResult: row.optedOut
					? row.lastResult
					: {
							at: new Date().toISOString(),
							steps: [],
							kept: row.keptPorts,
							ownRules: 0,
							passwordLogins: 0,
							rolledBack: false,
							error: message,
							expected: row.lastResult?.expected,
						},
				updatedAt: new Date(),
			})
			.where(eq(abhashServerBaseline.target, target));
		throw error;
	} finally {
		running.delete(target);
	}
};

const entryFor = (
	target: string,
	name: string,
	result: BaselineResult | null,
	reason: string | null,
): BaselineReportEntry => ({
	target,
	name,
	status: result
		? resultStatus(result.steps, result.rolledBack)
		: reason?.startsWith("Skipped")
			? "skipped"
			: "failed",
	steps: result?.steps ?? [],
	kept: result?.kept ?? [],
	passwordLogins: result?.passwordLogins ?? 0,
	reason,
});

export const notifyBaselineReport = async (
	organizationId: string,
	report: BaselineReport,
) => {
	const count = (status: BaselineReportEntry["status"]) =>
		report.entries.filter((entry) => entry.status === status).length;
	const kept = report.entries.flatMap((entry) =>
		entry.kept
			.filter((port) => port.scope === "any")
			.map((port) => `${entry.name} ${port.port}/${port.protocol}`),
	);
	const passwords = report.entries
		.filter((entry) => entry.passwordLogins > 0)
		.map((entry) => entry.name);
	await emitEvent(organizationId, "security.baseline", {
		at: report.at,
		applied: count("applied"),
		partial: count("partial"),
		failed: count("failed"),
		skipped: count("skipped"),
		keptOpen: kept,
	}).catch(() => 0);
	await sendFactsNotification(organizationId, {
		title: "Security baseline applied",
		event: "security-baseline-applied",
		facts: [
			{
				name: "Servers",
				value: `${count("applied")} done, ${count("partial")} partly, ${count("failed")} failed, ${count("skipped")} skipped`,
			},
			{
				name: "Kept open to the internet",
				value: kept.length > 0 ? kept.slice(0, 20).join(", ") : "Nothing",
			},
			...(passwords.length > 0
				? [
						{
							name: "Password login still on",
							value: `${passwords.join(", ")}: someone signed in with a password in the last 30 days`,
						},
					]
				: []),
			...report.entries
				.filter((entry) => entry.reason)
				.slice(0, 10)
				.map((entry) => ({ name: entry.name, value: entry.reason as string })),
			{
				name: "What to do",
				value:
					"Review the list on the Security page and narrow or close what doesn't need to be public.",
			},
		],
	}).catch(() => 0);
};

let rolloutRunning = false;

/**
 * On startup: every server whose baseline is older than the code gets it,
 * one at a time, the host last. Nothing runs where the owner turned it off.
 */
export const runBaselineRollout = async () => {
	if (IS_CLOUD || rolloutRunning) return;
	rolloutRunning = true;
	try {
		const organizations = await db.query.organization.findMany({
			orderBy: [asc(organization.createdAt)],
			columns: { id: true },
		});
		const hostOrg = organizations[0]?.id ?? null;
		for (const { id: organizationId } of organizations) {
			if (!(await getBaselineSettings(organizationId)).auto) continue;
			const [servers, rows] = await Promise.all([
				db.query.server.findMany({
					where: eq(server.organizationId, organizationId),
					columns: {
						serverId: true,
						name: true,
						serverStatus: true,
						sshKeyId: true,
					},
					orderBy: [asc(server.name)],
				}),
				db.query.abhashServerBaseline.findMany({
					where: eq(abhashServerBaseline.organizationId, organizationId),
				}),
			]);
			const byTarget = new Map(rows.map((row) => [row.target, row]));
			const due = (target: string) => {
				const row = byTarget.get(target);
				return !row?.optedOut && (row?.version ?? 0) < BASELINE_VERSION;
			};
			const entries: BaselineReportEntry[] = [];
			for (const row of servers) {
				if (!due(row.serverId)) continue;
				if (row.serverStatus === "inactive" || !row.sshKeyId) {
					entries.push(
						entryFor(
							row.serverId,
							row.name,
							null,
							row.sshKeyId
								? "Skipped: the server is switched off in Dokploy"
								: "Skipped: no SSH key",
						),
					);
					continue;
				}
				try {
					const result = await applyBaseline(row.serverId, organizationId);
					entries.push(entryFor(row.serverId, row.name, result, result.error));
				} catch (error) {
					entries.push(
						entryFor(
							row.serverId,
							row.name,
							null,
							error instanceof Error ? error.message : String(error),
						),
					);
				}
			}
			if (organizationId === hostOrg && due(HOST)) {
				try {
					const result = await applyBaseline(HOST, organizationId);
					entries.push(entryFor(HOST, "Dokploy host", result, result.error));
				} catch (error) {
					entries.push(
						entryFor(
							HOST,
							"Dokploy host",
							null,
							error instanceof Error ? error.message : String(error),
						),
					);
				}
			}
			if (entries.length === 0) continue;
			const report: BaselineReport = { at: new Date().toISOString(), entries };
			await setSetting(reportKey(organizationId), report);
			await notifyBaselineReport(organizationId, report);
		}
	} finally {
		rolloutRunning = false;
	}
};

const inspect = async (target: string): Promise<Record<string, string>> => {
	const result =
		target === HOST
			? await execHost(inspectBaselineScript(), "DOKPLOY_INSPECT")
			: await execPooled(
					target,
					asRoot(inspectBaselineScript(), "DOKPLOY_INSPECT"),
					{
						timeoutMs: 30_000,
					},
				);
	if (!result.stdout.includes("FW_HASH=")) {
		throw new Error((result.stderr || "No answer").slice(0, 200));
	}
	return parseInspect(result.stdout);
};

const sameChanges = (
	a: BaselineDrift["changed"],
	b: BaselineDrift["changed"],
) => JSON.stringify(a) === JSON.stringify(b);

/** Compares one server with what the baseline put there, then restores or notifies. */
export const checkBaselineDrift = async (target: string) => {
	const row = await db.query.abhashServerBaseline.findFirst({
		where: eq(abhashServerBaseline.target, target),
	});
	const expected = row?.lastResult?.expected;
	if (!row || row.optedOut || !expected || row.status === "applying") {
		return null;
	}
	// The firewall page can apply rules too; whatever was applied last is what
	// should be there.
	const firewall =
		target === HOST || !expected.firewallHash
			? null
			: await db.query.abhashServerFirewall.findFirst({
					where: eq(abhashServerFirewall.serverId, target),
					columns: { appliedHash: true },
				});
	const changed = compareDrift(await inspect(target), {
		...expected,
		firewallHash: firewall?.appliedHash ?? expected.firewallHash,
	});
	const previous = row.lastDrift;
	if (changed.length === 0) {
		if (previous && previous.changed.length > 0) {
			await db
				.update(abhashServerBaseline)
				.set({
					lastDrift: { ...previous, changed: [] },
					updatedAt: new Date(),
				})
				.where(eq(abhashServerBaseline.target, target));
		}
		return { changed, restored: false };
	}
	let restored = false;
	if (row.driftAction === "restore") {
		restored = await applyBaseline(target, row.organizationId, {
			pieces: [...new Set(changed.map((change) => change.piece))],
		})
			.then((result) => !result.rolledBack)
			.catch(() => false);
	}
	const drift: BaselineDrift = {
		at: new Date().toISOString(),
		changed,
		restored,
	};
	await db
		.update(abhashServerBaseline)
		.set({ lastDrift: drift, updatedAt: new Date() })
		.where(eq(abhashServerBaseline.target, target));
	if (!previous || !sameChanges(previous.changed, changed) || restored) {
		const name =
			target === HOST
				? "Dokploy host"
				: ((
						await db.query.server.findFirst({
							where: eq(server.serverId, target),
							columns: { name: true },
						})
					)?.name ?? target);
		await emitEvent(row.organizationId, "security.drift", {
			target,
			name,
			changed,
			restored,
		}).catch(() => 0);
		await sendFactsNotification(row.organizationId, {
			title: restored
				? `Security baseline restored on ${name}`
				: `Security baseline changed on ${name}`,
			event: "security-baseline-drift",
			facts: [
				...changed.map((change) => ({
					name: pieceLabel(change.piece),
					value: change.detail,
				})),
				{
					name: "What happened",
					value: restored
						? "Dokploy put the baseline back."
						: "Nothing yet. Apply the baseline again from the Security page, or set this server to restore on its own.",
				},
			],
		}).catch(() => 0);
	}
	return { changed, restored };
};

export const checkAllBaselineDrift = async () => {
	if (IS_CLOUD) return;
	const rows = await db.query.abhashServerBaseline.findMany({
		where: eq(abhashServerBaseline.optedOut, false),
		columns: { target: true },
	});
	for (const row of rows) {
		await checkBaselineDrift(row.target).catch((error) =>
			console.error(
				`[baseline] drift check on ${row.target} failed:`,
				error instanceof Error ? error.message : error,
			),
		);
	}
};

/** Changes one kept port and applies the firewall again for that server. */
export const setKeptScope = async (
	target: string,
	organizationId: string,
	entry: { protocol: "tcp" | "udp"; port: number },
	scope: KeptPort["scope"],
) => {
	const row = await ensureBaselineRow(target, organizationId);
	const next = row.keptPorts.map((port) =>
		port.protocol === entry.protocol && port.port === entry.port
			? { ...port, scope }
			: port,
	);
	await db
		.update(abhashServerBaseline)
		.set({ keptPorts: next, updatedAt: new Date() })
		.where(eq(abhashServerBaseline.target, target));
	return next;
};

/** Databases with a published port on a server, which the firewall keeps to the mesh unless opened. */
export const publishedDatabases = async (organizationId: string) => {
	const servers = await db.query.server.findMany({
		where: eq(server.organizationId, organizationId),
		columns: { serverId: true, name: true },
	});
	const names = new Map(servers.map((row) => [row.serverId, row.name]));
	const found: {
		serverId: string;
		serverName: string;
		appName: string;
		name: string;
		port: number;
	}[] = [];
	for (const table of [postgres, mysql, mariadb, mongo, redis] as const) {
		const rows = await db
			.select({
				serverId: table.serverId,
				appName: table.appName,
				name: table.name,
				externalPort: table.externalPort,
			})
			.from(table)
			.where(isNotNull(table.externalPort));
		for (const row of rows) {
			if (!row.serverId || !row.externalPort || !names.has(row.serverId))
				continue;
			found.push({
				serverId: row.serverId,
				serverName: names.get(row.serverId) as string,
				appName: row.appName,
				name: row.name,
				port: row.externalPort,
			});
		}
	}
	return found.sort(
		(a, b) => a.serverName.localeCompare(b.serverName) || a.port - b.port,
	);
};
