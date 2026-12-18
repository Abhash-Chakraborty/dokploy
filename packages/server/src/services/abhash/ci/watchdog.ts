/**
 * Keeps the CI loops (queue pump, GitHub poller) from freezing on one call
 * that never returns. Each pass reports the step it is on; when a step makes
 * no progress for `limitMs`, the pass is given up, the step is logged, and
 * the loop carries on. The abandoned pass stops at its next step.
 */

/** Thrown into a pass that was given up, at its next step. */
export class StalePassError extends Error {
	constructor(readonly loop: string) {
		super(`${loop}: this pass was given up after it stopped making progress`);
		this.name = "StalePassError";
	}
}

export type Step = (name: string) => void;

export type PassOutcome<T> =
	{ ok: true; value: T } | { ok: false; step: string; stuckMs: number };

const CHECK_MS = 15_000;

export const runPassWithWatchdog = <T>(
	loop: string,
	limitMs: number,
	pass: (step: Step) => Promise<T>,
	options: { checkMs?: number; now?: () => number } = {},
): Promise<PassOutcome<T>> => {
	const now = options.now ?? Date.now;
	let current = "start";
	let since = now();
	let alive = true;
	const step: Step = (name) => {
		if (!alive) throw new StalePassError(loop);
		current = name;
		since = now();
	};
	return new Promise<PassOutcome<T>>((resolve, reject) => {
		const timer = setInterval(() => {
			const stuckMs = now() - since;
			if (stuckMs < limitMs) return;
			alive = false;
			clearInterval(timer);
			console.error(
				`[ci] ${loop} was stuck at "${current}" for ${Math.round(stuckMs / 1000)} s; giving up this pass and starting over`,
			);
			resolve({ ok: false, step: current, stuckMs });
		}, options.checkMs ?? CHECK_MS);
		timer.unref?.();
		pass(step).then(
			(value) => {
				clearInterval(timer);
				if (alive) resolve({ ok: true, value });
			},
			(error) => {
				clearInterval(timer);
				if (!alive || error instanceof StalePassError) return;
				reject(error);
			},
		);
	});
};
