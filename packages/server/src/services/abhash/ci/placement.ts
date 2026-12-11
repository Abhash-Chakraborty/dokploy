import { busyScore, holdReason, type Pressure } from "../builds/placement";

export type CiCandidate = {
	id: string;
	name: string;
	pressure: Pressure | null;
	running: number;
};

export type CiPlacement = { target: string; name: string } | { wait: string };

/** The least busy allowed server with a free CI slot, or why the job waits. */
export const pickCiTarget = (input: {
	candidates: CiCandidate[];
	maxPerServer: number;
	maxTotal: number;
}): CiPlacement => {
	const { candidates, maxPerServer, maxTotal } = input;
	if (candidates.length === 0)
		return { wait: "No server is allowed to run CI jobs" };
	const total = candidates.reduce((sum, c) => sum + c.running, 0);
	if (total >= maxTotal) return { wait: `All ${maxTotal} CI slots are in use` };
	const withRoom = candidates.filter((c) => c.running < maxPerServer);
	if (withRoom.length === 0)
		return { wait: "Every CI server is running as many jobs as it may" };
	const healthy = withRoom.filter((c) => !holdReason(c.pressure));
	if (healthy.length === 0) {
		const first = withRoom[0] as CiCandidate;
		return {
			wait: `Waiting for room: ${first.name}: ${holdReason(first.pressure)}`,
		};
	}
	const best = healthy
		.map((c) => ({ c, score: busyScore(c.pressure, c.running) }))
		.sort((a, b) => a.score - b.score)[0]?.c as CiCandidate;
	return { target: best.id, name: best.name };
};
