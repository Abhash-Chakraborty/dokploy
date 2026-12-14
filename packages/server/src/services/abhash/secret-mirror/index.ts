import { and, eq } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashSecretMirror,
	abhashSecretMirrorItem,
	type VaultProviderConfig,
} from "../../../db/schema";
import { findDestinationById } from "../../destination";
import { findVaultProviderById } from "../../vault-provider";
import { sendFactsNotification } from "../notify";
import { onVaultChange } from "../vault/events";
import { buildMirrorItems, itemDigest, type MirrorItem } from "./items";
import { onePasswordWriter } from "./onepassword";
import { ageCopyWriter } from "./r2-age";
import type { MirrorWriter } from "./types";

export * from "./items";
export * from "./r2-age";
export * from "./types";

const WRITERS: Partial<
	Record<VaultProviderConfig["providerType"], MirrorWriter>
> = {
	onepassword: onePasswordWriter as MirrorWriter,
};

export const mirrorWriterFor = (
	providerType: VaultProviderConfig["providerType"],
) => WRITERS[providerType] ?? null;

export const mirrorSupported = (
	providerType: VaultProviderConfig["providerType"],
) => providerType in WRITERS;

/** Collects a burst of changes, such as an import of many secrets, into one push. */
const DEBOUNCE_MS = 1_500;
const NOTIFY_AFTER_FAILURES = 3;

export const retryDelayMs = (failedAttempts: number) =>
	Math.min(30_000 * 2 ** Math.max(0, failedAttempts - 1), 60 * 60_000);

const shared = globalThis as unknown as {
	__abhashMirror?: {
		timers: Map<string, ReturnType<typeof setTimeout>>;
		running: Set<string>;
		again: Set<string>;
		unsubscribe?: () => void;
	};
};
shared.__abhashMirror ??= {
	timers: new Map(),
	running: new Set(),
	again: new Set(),
};
const state = shared.__abhashMirror;

export const requestMirrorSync = (mirrorId: string, delayMs = DEBOUNCE_MS) => {
	const existing = state.timers.get(mirrorId);
	if (existing) clearTimeout(existing);
	const timer = setTimeout(() => {
		state.timers.delete(mirrorId);
		void runMirrorSync(mirrorId).catch((error) =>
			console.error(`Secret provider copy ${mirrorId} failed`, error),
		);
	}, delayMs);
	timer.unref?.();
	state.timers.set(mirrorId, timer);
};

/** Every enabled copy that may hold something from this change. */
export const requestOrganizationSync = async (
	organizationId: string | null,
) => {
	const mirrors = await db.query.abhashSecretMirror.findMany({
		where: organizationId
			? and(
					eq(abhashSecretMirror.organizationId, organizationId),
					eq(abhashSecretMirror.enabled, true),
				)
			: eq(abhashSecretMirror.enabled, true),
		columns: { id: true },
	});
	for (const mirror of mirrors) requestMirrorSync(mirror.id);
};

export type MirrorSyncResult = {
	written: number;
	removed: number;
	unchanged: number;
	failed: number;
};

type KnownItem = Pick<
	typeof abhashSecretMirrorItem.$inferSelect,
	"itemKey" | "remoteId" | "digest" | "error" | "title"
>;

/**
 * What a run has to do: write items that are new, changed or failed last
 * time, leave the rest alone, and take away what Dokploy no longer has.
 */
export const planMirrorSync = <K extends KnownItem>(
	wanted: MirrorItem[],
	known: K[],
	digestOf: (item: MirrorItem) => string = itemDigest,
) => {
	const left = new Map(known.map((row) => [row.itemKey, row]));
	const write: { item: MirrorItem; digest: string; remoteId: string | null }[] =
		[];
	const unchanged: MirrorItem[] = [];
	for (const item of wanted) {
		const row = left.get(item.key);
		left.delete(item.key);
		const digest = digestOf(item);
		if (row?.remoteId && row.digest === digest && !row.error) {
			unchanged.push(item);
		} else {
			write.push({ item, digest, remoteId: row?.remoteId ?? null });
		}
	}
	return { write, unchanged, remove: [...left.values()] };
};

type MirrorSink = { writer: MirrorWriter<unknown>; config: unknown };

/** The writer and its settings for a copy, by where the copy goes. */
export const resolveMirrorSink = async (mirror: {
	vaultProviderId: string | null;
	destinationId: string | null;
	ageRecipient: string | null;
}): Promise<MirrorSink> => {
	if (mirror.destinationId) {
		if (!mirror.ageRecipient) {
			throw new Error("This copy has no encryption key");
		}
		return {
			writer: ageCopyWriter as MirrorWriter<unknown>,
			config: {
				destination: await findDestinationById(mirror.destinationId),
				recipient: mirror.ageRecipient,
			},
		};
	}
	if (!mirror.vaultProviderId) throw new Error("This copy has no target");
	const provider = await findVaultProviderById(mirror.vaultProviderId);
	const writer = mirrorWriterFor(provider.providerType);
	if (!writer) {
		throw new Error(`${provider.providerType} can't keep a copy yet`);
	}
	return {
		writer: writer as MirrorWriter<unknown>,
		config: provider.config as VaultProviderConfig,
	};
};

const message = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/**
 * Brings the provider in line with Dokploy: writes what changed, removes what
 * Dokploy no longer has. Compares against what it last wrote, so a missed
 * change event is caught by the next run instead of being lost.
 */
export const runMirrorSync = async (
	mirrorId: string,
): Promise<MirrorSyncResult | null> => {
	if (state.running.has(mirrorId)) {
		state.again.add(mirrorId);
		return null;
	}
	state.running.add(mirrorId);
	try {
		return await syncOnce(mirrorId);
	} finally {
		state.running.delete(mirrorId);
		if (state.again.delete(mirrorId)) requestMirrorSync(mirrorId, 0);
	}
};

const syncOnce = async (mirrorId: string): Promise<MirrorSyncResult | null> => {
	const mirror = await db.query.abhashSecretMirror.findFirst({
		where: eq(abhashSecretMirror.id, mirrorId),
	});
	if (!mirror?.enabled) return null;
	const result: MirrorSyncResult = {
		written: 0,
		removed: 0,
		unchanged: 0,
		failed: 0,
	};
	const errors: string[] = [];
	try {
		const { writer, config } = await resolveMirrorSink(mirror);
		const wanted = await buildMirrorItems(mirror);
		const plan = planMirrorSync(
			wanted,
			await db.query.abhashSecretMirrorItem.findMany({
				where: eq(abhashSecretMirrorItem.mirrorId, mirror.id),
			}),
		);
		result.unchanged = plan.unchanged.length;

		for (const { item, digest, remoteId: knownId } of plan.write) {
			try {
				const remoteId = await writer.upsert(
					config,
					mirror.target,
					item,
					knownId,
				);
				await db
					.insert(abhashSecretMirrorItem)
					.values({
						mirrorId: mirror.id,
						itemKey: item.key,
						remoteId,
						title: item.title,
						digest,
						syncedAt: new Date(),
						error: null,
					})
					.onConflictDoUpdate({
						target: [
							abhashSecretMirrorItem.mirrorId,
							abhashSecretMirrorItem.itemKey,
						],
						set: {
							remoteId,
							title: item.title,
							digest,
							syncedAt: new Date(),
							error: null,
						},
					});
				result.written++;
			} catch (error) {
				result.failed++;
				errors.push(`${item.title}: ${message(error)}`);
				await db
					.insert(abhashSecretMirrorItem)
					.values({
						mirrorId: mirror.id,
						itemKey: item.key,
						title: item.title,
						error: message(error),
					})
					.onConflictDoUpdate({
						target: [
							abhashSecretMirrorItem.mirrorId,
							abhashSecretMirrorItem.itemKey,
						],
						set: { title: item.title, error: message(error) },
					});
			}
		}

		for (const row of plan.remove) {
			try {
				if (row.remoteId)
					await writer.remove(config, mirror.target, row.remoteId);
				await db
					.delete(abhashSecretMirrorItem)
					.where(
						and(
							eq(abhashSecretMirrorItem.mirrorId, mirror.id),
							eq(abhashSecretMirrorItem.itemKey, row.itemKey),
						),
					);
				result.removed++;
			} catch (error) {
				result.failed++;
				errors.push(`${row.title}: ${message(error)}`);
				await db
					.update(abhashSecretMirrorItem)
					.set({ error: message(error) })
					.where(
						and(
							eq(abhashSecretMirrorItem.mirrorId, mirror.id),
							eq(abhashSecretMirrorItem.itemKey, row.itemKey),
						),
					);
			}
		}
	} catch (error) {
		result.failed++;
		errors.push(message(error));
	}

	if (errors.length) await recordFailure(mirror, errors);
	else await recordSuccess(mirror);
	return result;
};

type MirrorRow = typeof abhashSecretMirror.$inferSelect;

const recordFailure = async (mirror: MirrorRow, errors: string[]) => {
	const failedAttempts = mirror.failedAttempts + 1;
	const delay = retryDelayMs(failedAttempts);
	const notify =
		failedAttempts >= NOTIFY_AFTER_FAILURES && !mirror.failureNotifiedAt;
	await db
		.update(abhashSecretMirror)
		.set({
			lastError: errors.slice(0, 5).join("\n"),
			failingSince: mirror.failingSince ?? new Date(),
			failedAttempts,
			nextAttemptAt: new Date(Date.now() + delay),
			...(notify ? { failureNotifiedAt: new Date() } : {}),
		})
		.where(eq(abhashSecretMirror.id, mirror.id));
	requestMirrorSync(mirror.id, delay);
	if (notify) {
		await sendFactsNotification(mirror.organizationId, {
			event: "vault-copy-failing",
			title: "Dokploy can't update its copy in a secret provider",
			facts: [
				{ name: "Copy", value: mirror.targetName || mirror.target },
				{
					name: "Failing since",
					value: (mirror.failingSince ?? new Date()).toISOString(),
				},
				{ name: "Error", value: errors[0] ?? "unknown" },
				{ name: "Next try", value: `in ${Math.round(delay / 60_000)} min` },
			],
		}).catch((error) => console.error("Could not send copy failure", error));
	}
};

const recordSuccess = async (mirror: MirrorRow) => {
	await db
		.update(abhashSecretMirror)
		.set({
			lastSyncedAt: new Date(),
			lastError: null,
			failingSince: null,
			failedAttempts: 0,
			nextAttemptAt: null,
			failureNotifiedAt: null,
		})
		.where(eq(abhashSecretMirror.id, mirror.id));
	if (mirror.failureNotifiedAt) {
		await sendFactsNotification(mirror.organizationId, {
			event: "vault-copy-failing",
			title: "Dokploy's copy in the secret provider is up to date again",
			facts: [{ name: "Copy", value: mirror.targetName || mirror.target }],
		}).catch((error) => console.error("Could not send copy recovery", error));
	}
};

/**
 * Called once at startup: listens for changes and catches up on anything that
 * changed while Dokploy was down or a retry was waiting.
 */
export const initSecretMirror = async () => {
	state.unsubscribe?.();
	state.unsubscribe = onVaultChange((change) => {
		void requestOrganizationSync(change.organizationId).catch((error) =>
			console.error("Could not start secret provider copy", error),
		);
	});
	const mirrors = await db.query.abhashSecretMirror.findMany({
		where: eq(abhashSecretMirror.enabled, true),
		columns: { id: true, nextAttemptAt: true },
	});
	for (const mirror of mirrors) {
		const wait = mirror.nextAttemptAt
			? Math.max(0, mirror.nextAttemptAt.getTime() - Date.now())
			: 0;
		requestMirrorSync(mirror.id, Math.max(wait, 10_000));
	}
};

export const mirrorItemCounts = async (mirrorId: string) => {
	const rows = await db.query.abhashSecretMirrorItem.findMany({
		where: eq(abhashSecretMirrorItem.mirrorId, mirrorId),
		columns: { itemKey: true, title: true, error: true, syncedAt: true },
	});
	return {
		synced: rows.filter((r) => !r.error && r.syncedAt).length,
		failed: rows
			.filter((r) => r.error)
			.map((r) => ({ title: r.title, error: r.error })),
	};
};
