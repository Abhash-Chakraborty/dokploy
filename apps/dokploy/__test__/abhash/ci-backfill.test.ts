import {
	afterWait,
	BACKFILL_GRACE_MS,
	pickCiTarget,
} from "@dokploy/server/services/abhash/ci/placement";
import { describe, expect, it } from "vitest";

const now = Date.parse("2026-12-18T12:00:00Z");
const ago = (ms: number) => new Date(now - ms).toISOString();

describe("queue backfill", () => {
	it("lets a smaller job pass one that waits for memory", () => {
		expect(
			afterWait({ backfill: true, firstWaitingQueuedAt: ago(60_000), now }),
		).toBe("next");
	});

	it("sets the waiting job's memory aside once its grace is over, so it isn't starved", () => {
		expect(
			afterWait({
				backfill: true,
				firstWaitingQueuedAt: ago(BACKFILL_GRACE_MS + 1000),
				now,
			}),
		).toBe("reserve");
	});

	it("stops at once when every slot is taken", () => {
		expect(
			afterWait({ backfill: false, firstWaitingQueuedAt: ago(0), now }),
		).toBe("stop");
	});

	const server = (over: Record<string, unknown>) => ({
		id: "s1",
		name: "build",
		running: 3,
		reservedGb: 24,
		shape: { cpus: 8, memoryGb: 32, arch: "x64" },
		pressure: null,
		...over,
	});

	it("marks only memory waits as ones a smaller job can pass", () => {
		const big = pickCiTarget({
			candidates: [server({})] as never,
			maxPerServer: 9,
			maxTotal: 9,
			size: { cpus: 8, memoryGb: 16, arch: null, label: "dokploy-8cpu" },
		});
		expect(big).toMatchObject({ backfill: true });
		const small = pickCiTarget({
			candidates: [server({})] as never,
			maxPerServer: 9,
			maxTotal: 9,
			size: { cpus: 2, memoryGb: 3.5, arch: null, label: null },
		});
		expect(small).toMatchObject({ target: "s1" });
		const full = pickCiTarget({
			candidates: [server({ running: 9 })] as never,
			maxPerServer: 9,
			maxTotal: 9,
			size: { cpus: 2, memoryGb: 3.5, arch: null, label: null },
		});
		expect(full).toMatchObject({ wait: expect.any(String) });
		expect(full).not.toHaveProperty("backfill");
	});
});
