import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../../db";
import {
	abhashServerFirewall,
	abhashServerMeta,
	server,
} from "../../../db/schema";
import { getWebServerSettings } from "../../web-server-settings";
import { tryAcquire } from "../jobs/locks";
import { defineJob } from "../jobs/registry";
import { inRanges, rangeFromIp } from "../mesh/ranges";
import { meshOrgSettings, orgNetworks, serverNetworks } from "../mesh/service";
import {
	notifyFirewallApplied,
	notifyFirewallCheckFailed,
	notifyFirewallDrift,
} from "../notifications/security-events";
import { connectCandidates } from "../ssh/address";
import { closeConnection, execPooled } from "../ssh/pool";
import { asRoot } from "../ssh/root";
import { emitEvent } from "../webhooks";
import { CGNAT_RANGE } from "./cidr";
import {
	type CompileContext,
	type CompiledRule,
	compileRules,
	pathOrigins,
	wouldLockOut,
} from "./compile";
import { probeAddresses, takeSnapshot } from "./reachability";
import {
	auditSnapshot,
	confirmedRegressions,
	countersScript,
	decideApply,
	describeRegressions,
	diffSnapshots,
	expectedState,
	type Finding,
	internalDropDelta,
	parseCounters,
	type ReachabilityReport,
	type Snapshot,
} from "./reachability-logic";
import {
	applyScript,
	confirmScript,
	inspectScript,
	type RenderedFirewall,
	render,
	rollbackNowScript,
} from "./render";

export const ROLLBACK_SECONDS = 120;

export const contextFor = async (
	serverId: string,
	organizationId: string,
): Promise<CompileContext> => {
	const row = await db.query.server.findFirst({
		where: eq(server.serverId, serverId),
		columns: { port: true, ipAddress: true },
	});
	const meta = await db.query.abhashServerMeta.findFirst({
		where: eq(abhashServerMeta.serverId, serverId),
	});
	const [mine, all, settings] = await Promise.all([
		serverNetworks(serverId),
		orgNetworks(organizationId),
		meshOrgSettings(organizationId),
	]);
	// With one network, only the preferred membership counts and its range is
	// derived from the server's address exactly as v0.52 did (CGNAT, else the
	// /16), so a range read from NetBird later can't change the rules.
	const networks = settings.multiNetwork
		? mine
		: mine.slice(0, 1).map((entry) => ({
				...entry,
				range: rangeFromIp(entry.meshIp) ?? entry.range,
			}));
	const meshSubnets = [...new Set(networks.map((entry) => entry.range))];
	const meshSubnet = meshSubnets[0] ?? null;
	const candidates = row
		? await connectCandidates({
				serverId,
				ipAddress: row.ipAddress,
				organizationId,
			})
		: [];
	const web = await getWebServerSettings().catch(() => null);
	const multi = settings.multiNetwork;
	return {
		serverId,
		organizationId,
		multiNetwork: multi,
		sshPort: row?.port ?? 22,
		meshSubnet,
		meshSubnets,
		// Dokploy reaches the server over the mesh or its public address; the
		// SSH rule must cover whichever it is. A server registered by its mesh
		// address is reached over the mesh whatever the stored default says.
		controlAddress:
			meta?.connectVia === "mesh" ||
			(row?.ipAddress && inRanges([CGNAT_RANGE, ...meshSubnets], row.ipAddress))
				? meshSubnet
				: null,
		controlAddresses: settings.multiNetwork
			? [
					...new Set(
						candidates.flatMap((candidate) => {
							const network = networks.find(
								(entry) => entry.providerId === candidate.providerId,
							);
							return network ? [network.range] : [];
						}),
					),
				]
			: undefined,
		// With several networks, rules from a network also match the
		// interface its traffic arrives on (see interfaceScoped).
		meshNetworks: multi
			? networks.map((entry) => ({
					providerId: entry.providerId,
					range: entry.range,
					interface: entry.interface,
				}))
			: undefined,
		controlNetworks: multi
			? [
					...new Set(
						candidates.flatMap((candidate) =>
							candidate.providerId &&
							networks.some(
								(entry) => entry.providerId === candidate.providerId,
							)
								? [candidate.providerId]
								: [],
						),
					),
				]
			: undefined,
		networks: all.map(({ providerId, name, kind, range, interface: on }) => ({
			providerId,
			name,
			kind,
			range,
			interface: on,
		})),
		meshKinds: settings.multiNetwork
			? [...new Set(networks.map((entry) => entry.kind))]
			: undefined,
		origins: pathOrigins({
			candidates,
			networks: [
				...networks,
				...all.filter(
					(entry) =>
						!networks.some((own) => own.providerId === entry.providerId),
				),
			],
			serverIp: web?.serverIp ?? null,
			multiNetwork: settings.multiNetwork,
			meshSubnet,
		}),
	};
};

export type FirewallPlan = {
	rules: CompiledRule[];
	rendered: RenderedFirewall;
	lockout: string | null;
	mode: "off" | "audit" | "enforce";
};

export const planFirewall = async (
	serverId: string,
	organizationId: string,
): Promise<FirewallPlan> => {
	const context = await contextFor(serverId, organizationId);
	const rules = await compileRules(context);
	const settings = await db.query.abhashServerFirewall.findFirst({
		where: eq(abhashServerFirewall.serverId, serverId),
	});
	return {
		rules,
		rendered: render(rules),
		lockout: wouldLockOut(rules, context),
		mode: settings?.mode ?? "off",
	};
};

export const ensureFirewallRow = async (
	serverId: string,
	organizationId: string,
) => {
	await db
		.insert(abhashServerFirewall)
		.values({ serverId, organizationId })
		.onConflictDoNothing();
	return db.query.abhashServerFirewall.findFirst({
		where: eq(abhashServerFirewall.serverId, serverId),
	});
};

/**
 * Applies a ruleset with a dead-man switch: the server rolls the change
 * back on its own unless Dokploy reconnects and confirms. A ruleset that
 * would cut Dokploy's own path is refused before anything runs.
 */
export const applyFirewall = async (
	serverId: string,
	organizationId: string,
	log: (line: string) => Promise<void> | void,
	options: { force?: boolean } = {},
) => {
	const settings = await ensureFirewallRow(serverId, organizationId);
	if (settings?.mode !== "enforce") {
		throw new Error(
			`The firewall is in ${settings?.mode ?? "off"} mode for this server; switch it to enforce first`,
		);
	}
	const plan = await planFirewall(serverId, organizationId);
	if (plan.lockout) throw new Error(plan.lockout);

	// What answers before the change, so the check after it can tell what the
	// new rules broke. A server that can't be snapshotted is still applied,
	// and the record says it was not checked.
	const { publicIp, proberIp } = await probeAddresses(serverId);
	const previousHash = await execPooled(
		serverId,
		asRoot(inspectScript(), "DOKPLOY_INSPECT"),
		{ timeoutMs: 30_000 },
	)
		.then((result) => /^HASH=([a-f0-9]+)$/m.exec(result.stdout)?.[1] ?? null)
		.catch(() => null);
	let before: Snapshot | null = null;
	const notes: string[] = [];
	try {
		before = (await takeSnapshot(serverId, publicIp)).snapshot;
		notes.push(...before.notes);
		await log(
			`Reachability before: ${before.internal.filter((entry) => entry.ok).length}/${before.internal.length} container ports reachable inside their networks, ${before.published.filter((entry) => entry.state === "open").length}/${before.published.length} published ports answer`,
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		notes.push(`Not checked: ${message}`);
		await log(`WARN could not take the reachability snapshot: ${message}`);
	}

	await log(`Applying ${plan.rules.length} rules (hash ${plan.rendered.hash})`);
	await log(
		`A rollback is armed for ${ROLLBACK_SECONDS}s; it fires unless Dokploy can still reach this server`,
	);
	const applied = await execPooled(
		serverId,
		asRoot(
			applyScript(plan.rendered, {
				rollbackSeconds: ROLLBACK_SECONDS,
				defaultIncoming: "deny",
			}),
			"DOKPLOY_APPLY",
		),
		{ timeoutMs: 120_000 },
	);
	if (applied.exitCode !== 0 || !applied.stdout.includes("APPLIED")) {
		const reason = `Applying failed: ${applied.stderr.slice(0, 400) || applied.stdout.slice(0, 400)}`;
		// Without this the firewall page shows a server in enforce mode with no
		// rules and no reason, which reads as protected.
		await db
			.update(abhashServerFirewall)
			.set({ lastError: reason, updatedAt: new Date() })
			.where(eq(abhashServerFirewall.serverId, serverId));
		throw new Error(reason);
	}

	// A brand-new connection: if the rules broke SSH, this fails and the
	// rollback the server armed puts everything back.
	closeConnection(serverId);
	try {
		const confirmed = await execPooled(
			serverId,
			asRoot(confirmScript(), "DOKPLOY_CONFIRM"),
			{ timeoutMs: 30_000 },
		);
		if (!confirmed.stdout.includes("CONFIRMED")) {
			throw new Error("The server did not confirm");
		}
	} catch (error) {
		await db
			.update(abhashServerFirewall)
			.set({
				lastError: `Could not reach the server after applying; it is rolling back. ${error instanceof Error ? error.message : error}`,
				updatedAt: new Date(),
			})
			.where(eq(abhashServerFirewall.serverId, serverId));
		throw new Error(
			"Could not reach the server after applying the rules. It rolls itself back within two minutes; nothing else is needed.",
		);
	}

	await log("Confirmed; the rollback is cancelled");

	const check = await checkAfterApply({
		serverId,
		publicIp,
		proberIp,
		before,
		rules: plan.rules,
		force: options.force ?? false,
		notes,
		log,
	});
	if (check.outcome === "rolled-back") {
		const reason = `Rolled back: the new rules broke ${describeRegressions(check.regressions)}`;
		await log(`ERROR ${reason}`);
		const rolledBack = await execPooled(
			serverId,
			asRoot(rollbackNowScript(previousHash), "DOKPLOY_ROLLBACK"),
			{ timeoutMs: 60_000 },
		).catch((error: unknown) => ({
			exitCode: 1,
			stdout: "",
			stderr: error instanceof Error ? error.message : String(error),
		}));
		const restored = rolledBack.stdout.includes("ROLLED_BACK");
		const message = restored
			? `${reason}. The previous rules are back in place; apply anyway to keep the new ones.`
			: `${reason}. Putting the previous rules back failed too (${(rolledBack.stderr || rolledBack.stdout).slice(0, 200)}); check the server.`;
		await db
			.update(abhashServerFirewall)
			.set({
				lastError: message.slice(0, 2000),
				lastCheck: check,
				updatedAt: new Date(),
			})
			.where(eq(abhashServerFirewall.serverId, serverId));
		await notifyFirewallCheckFailed(organizationId, serverId, message).catch(
			() => 0,
		);
		if (restored && before) {
			// Say whether the rollback brought it back, for the job log.
			const again = await takeSnapshot(serverId, publicIp).catch(() => null);
			if (again) {
				const still = diffSnapshots(
					before,
					again.snapshot,
					plan.rules,
					proberIp,
				).regressions;
				await log(
					still.length
						? `After the rollback still broken: ${describeRegressions(still)}`
						: "After the rollback everything that answered before answers again",
				);
			}
		}
		throw new Error(message);
	}

	await db
		.update(abhashServerFirewall)
		.set({
			appliedHash: plan.rendered.hash,
			appliedAt: new Date(),
			driftedAt: null,
			lastError:
				check.outcome === "applied-anyway"
					? `Applied anyway although it broke ${describeRegressions(check.regressions)}`.slice(
							0,
							2000,
						)
					: null,
			lastCheck: check,
			updatedAt: new Date(),
		})
		.where(eq(abhashServerFirewall.serverId, serverId));
	await notifyFirewallApplied(
		organizationId,
		serverId,
		plan.rules.length,
	).catch(() => 0);
	return {
		hash: plan.rendered.hash,
		rules: plan.rules.length,
		check: check.outcome,
		regressions: check.regressions.map((finding) => finding.message),
		warnings: check.warnings.map((finding) => finding.message),
	};
};

/**
 * The snapshot after an apply, compared with the one before. A regression
 * is only believed if a second snapshot shows it too.
 */
const checkAfterApply = async (input: {
	serverId: string;
	publicIp: string | null;
	proberIp: string | null;
	before: Snapshot | null;
	rules: CompiledRule[];
	force: boolean;
	notes: string[];
	log: (line: string) => Promise<void> | void;
}): Promise<ReachabilityReport> => {
	const { serverId, publicIp, proberIp, before, rules, force, notes, log } =
		input;
	const report = (
		outcome: ReachabilityReport["outcome"],
		regressions: Finding[] = [],
		warnings: Finding[] = [],
	): ReachabilityReport => ({
		outcome,
		checkedAt: new Date().toISOString(),
		regressions,
		warnings,
		probes: {
			internal: before?.internal.length ?? 0,
			published: before?.published.length ?? 0,
		},
		notes,
	});
	if (!before) return report("not-checked");
	try {
		const after = (await takeSnapshot(serverId, publicIp)).snapshot;
		let { regressions, warnings } = diffSnapshots(
			before,
			after,
			rules,
			proberIp,
		);
		if (regressions.length) {
			await log(
				`Possible breakage, checking again: ${describeRegressions(regressions)}`,
			);
			const again = (await takeSnapshot(serverId, publicIp)).snapshot;
			regressions = confirmedRegressions(
				regressions,
				diffSnapshots(before, again, rules, proberIp).regressions,
			);
		}
		for (const warning of warnings) await log(`WARN ${warning.message}`);
		const outcome = decideApply(regressions, force);
		if (outcome === "passed") {
			await log(
				"Reachability after: everything that answered before still does",
			);
		} else if (outcome === "applied-anyway") {
			await log(
				`WARN applied anyway as asked, although it broke ${describeRegressions(regressions)}`,
			);
		}
		return report(outcome, regressions, warnings);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		await log(`WARN could not check reachability after the apply: ${message}`);
		return report("not-checked");
	}
};

/**
 * The reachability check on its own, without changing anything: what the
 * server answers now, against what the rules Dokploy would apply say.
 */
export const checkReachability = async (
	serverId: string,
	organizationId: string,
) => {
	const settings = await ensureFirewallRow(serverId, organizationId);
	const plan = await planFirewall(serverId, organizationId);
	const { publicIp, proberIp } = await probeAddresses(serverId);
	const [{ snapshot, inventory }, live, counters] = await Promise.all([
		takeSnapshot(serverId, publicIp),
		execPooled(serverId, asRoot(inspectScript(), "DOKPLOY_INSPECT"), {
			timeoutMs: 30_000,
		}).then((result) => result.stdout),
		readInternalCounters(serverId),
	]);
	const findings = auditSnapshot(snapshot, inventory, plan.rules, proberIp);
	const liveHash = /^HASH=(\S+)$/m.exec(live)?.[1] ?? "none";
	const record: ReachabilityReport = {
		outcome: "audit",
		checkedAt: new Date().toISOString(),
		regressions: [],
		warnings: findings,
		probes: {
			internal: snapshot.internal.length,
			published: snapshot.published.length,
		},
		notes: snapshot.notes,
	};
	await db
		.update(abhashServerFirewall)
		.set({ lastCheck: record, updatedAt: new Date() })
		.where(eq(abhashServerFirewall.serverId, serverId));
	return {
		mode: settings?.mode ?? "off",
		liveHash,
		plannedHash: plan.rendered.hash,
		// Applying again would put exactly these rules back.
		inSync: liveHash === plan.rendered.hash,
		findings: findings.map((finding) => finding.message),
		internal: {
			reachable: snapshot.internal.filter((entry) => entry.ok).length,
			probed: snapshot.internal.length,
			failed: snapshot.internal
				.filter((entry) => !entry.ok)
				.map((entry) => `${entry.container}:${entry.port} on ${entry.network}`),
		},
		published: snapshot.published.map(
			(entry) =>
				`${entry.scope} ${entry.address}:${entry.port} ${entry.state} (${entry.owners.join(", ")}), rules say ${expectedState(plan.rules, entry, proberIp)}`,
		),
		counters,
		notes: snapshot.notes,
	};
};

const readInternalCounters = async (serverId: string) => {
	const result = await execPooled(
		serverId,
		asRoot(countersScript(), "DOKPLOY_FWCOUNTERS"),
		{ timeoutMs: 30_000 },
	);
	return parseCounters(result.stdout);
};

/**
 * Hourly: whether DOKPLOY-FW dropped connections that came from a Docker
 * bridge on the server since the last look. Containers reaching each other
 * never pass a published port, so a rising counter means the firewall is
 * cutting traffic between them, the failure v0.54.9 fixed.
 */
export const checkInternalTraffic = async (
	serverId: string,
	organizationId: string,
) => {
	const settings = await ensureFirewallRow(serverId, organizationId);
	if (settings?.mode !== "enforce") {
		return { checked: false as const };
	}
	const { counters, installed } = await readInternalCounters(serverId);
	if (!installed) {
		return { checked: false as const, reason: "no accounting rules yet" };
	}
	const blocked = internalDropDelta(settings.internalCounters, counters);
	const message = blocked.length
		? `DOKPLOY-FW blocked traffic from containers on this server: ${blocked
				.map((entry) => `${entry.drops} to port ${entry.port}`)
				.join(", ")}`
		: null;
	await db
		.update(abhashServerFirewall)
		.set({
			internalCounters: Object.fromEntries(
				counters.map((counter) => [counter.key, counter.packets]),
			),
			internalBlockedAt: message
				? (settings.internalBlockedAt ?? new Date())
				: null,
			internalBlocked: message,
			updatedAt: new Date(),
		})
		.where(eq(abhashServerFirewall.serverId, serverId));
	// The first hourly run only learns the counters it compares against.
	const firstLook = !settings.internalCounters;
	if (message && !settings.internalBlockedAt && !firstLook) {
		await notifyFirewallCheckFailed(organizationId, serverId, message).catch(
			() => 0,
		);
	}
	return { checked: true as const, blocked, message };
};

export const checkDrift = async (serverId: string, organizationId: string) => {
	const settings = await ensureFirewallRow(serverId, organizationId);
	if (!settings || settings.mode === "off") return { drift: false as const };
	const plan = await planFirewall(serverId, organizationId);
	const result = await execPooled(
		serverId,
		asRoot(inspectScript(), "DOKPLOY_INSPECT"),
		{ timeoutMs: 30_000 },
	);
	const live = Object.fromEntries(
		result.stdout
			.split("\n")
			.map((line) => line.split("="))
			.filter((parts) => parts.length === 2)
			.map(([key, value]) => [key as string, (value as string).trim()]),
	);
	const drift =
		settings.mode === "enforce" &&
		// "inactive" contains "active", so compare the word exactly.
		(live.HASH !== plan.rendered.hash || live.UFW !== "active");
	await db
		.update(abhashServerFirewall)
		.set({ driftedAt: drift ? new Date() : null, updatedAt: new Date() })
		.where(eq(abhashServerFirewall.serverId, serverId));
	if (drift && !settings.driftedAt) {
		await emitEvent(organizationId, "firewall.drift", { serverId, live });
		await notifyFirewallDrift(organizationId, serverId, live).catch(() => 0);
	}
	return { drift, live, expected: plan.rendered.hash };
};

const LOCK_WAIT_MS = 15 * 60_000;

/** Two applies racing on one server would each disarm the other's rollback. */
const withServerLock = async <T>(
	serverId: string,
	signal: AbortSignal,
	run: () => Promise<T>,
): Promise<T> => {
	const deadline = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		const lease = await tryAcquire(`firewall:${serverId}`, 1);
		if (lease) {
			try {
				return await run();
			} finally {
				await lease.release();
			}
		}
		if (signal.aborted) throw new Error("Cancelled");
		if (Date.now() > deadline) {
			throw new Error(
				"Another firewall change is still running on this server",
			);
		}
		await new Promise((resolve) => setTimeout(resolve, 3_000));
	}
};

/**
 * Every server is still attempted, but a run where any of them failed is a
 * failed run. Returning normally marked it succeeded, so Activity reported a
 * firewall in place on servers that had none.
 */
export const summarizeApplyFailures = (
	results: Record<string, string>,
): string | null => {
	const failed = Object.entries(results).filter(([, outcome]) =>
		outcome.startsWith("failed:"),
	);
	if (failed.length === 0) return null;
	return `${failed.length} of ${Object.keys(results).length} server(s) failed: ${failed
		.map(([id, outcome]) => `${id} ${outcome.slice("failed: ".length).trim()}`)
		.join("; ")
		.slice(0, 800)}`;
};

export const firewallApplyJob = defineJob({
	type: "firewall.apply",
	queue: "abhash-infra",
	input: z.object({
		organizationId: z.string(),
		serverIds: z.array(z.string()).min(1).max(100),
		/** Keep the new rules even when the reachability check finds breakage. */
		force: z.boolean().optional(),
	}),
	title: (input) =>
		`Apply the firewall to ${input.serverIds.length} server(s)${input.force ? " (apply anyway)" : ""}`,
	destructive: true,
	timeoutMs: 30 * 60_000,
	// One lock per server, taken as each is reached: a job-level lock can
	// only name one key, which left every server but the first unguarded.
	run: async ({ input, log, progress, signal }) => {
		const results: Record<string, string> = {};
		let done = 0;
		for (const serverId of input.serverIds) {
			try {
				const result = await withServerLock(serverId, signal, () =>
					applyFirewall(serverId, input.organizationId, log, {
						force: input.force,
					}),
				);
				results[serverId] =
					result.check === "applied-anyway"
						? `applied anyway ${result.hash}; broke: ${result.regressions.join("; ")}`
						: `applied ${result.hash} (reachability ${result.check})`;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				results[serverId] = `failed: ${message}`;
				await log(`ERROR ${message}`);
			}
			done++;
			await progress((done / input.serverIds.length) * 100);
		}
		const failure = summarizeApplyFailures(results);
		if (failure) throw new Error(failure);
		return results;
	},
});

export const firewallDriftJob = defineJob({
	type: "firewall.check-drift",
	queue: "abhash-infra",
	input: z.object({ organizationId: z.string().optional() }),
	title: () => "Check the firewalls for drift and blocked internal traffic",
	timeoutMs: 10 * 60_000,
	// Hourly, and almost always finds nothing. A run that did find drift
	// keeps its history so the evidence survives.
	ephemeral: (result) => {
		const found = result as {
			drifted?: string[];
			internalBlocked?: string[];
		} | null;
		return (
			(found?.drifted?.length ?? 0) === 0 &&
			(found?.internalBlocked?.length ?? 0) === 0
		);
	},
	run: async ({ input, log }) => {
		const all = await db.query.abhashServerFirewall.findMany();
		const rows = input.organizationId
			? all.filter((row) => row.organizationId === input.organizationId)
			: all;
		const drifted: string[] = [];
		const internalBlocked: string[] = [];
		for (const row of rows) {
			if (row.mode === "off") continue;
			const result = await checkDrift(row.serverId, row.organizationId).catch(
				() => ({ drift: false as const }),
			);
			if (result.drift) {
				drifted.push(row.serverId);
				await log(`${row.serverId}: drifted from what Dokploy applied`);
			}
			// Same hour, same connection: is DOKPLOY-FW cutting traffic between
			// containers on this server?
			const internal = await checkInternalTraffic(
				row.serverId,
				row.organizationId,
			).catch(() => ({ checked: false as const }));
			if ("message" in internal && internal.message) {
				internalBlocked.push(row.serverId);
				await log(`${row.serverId}: ${internal.message}`);
			}
		}
		return { checked: rows.length, drifted, internalBlocked };
	},
});
