import { quote } from "shell-quote";

export type Runner = (
	command: string,
) => Promise<{ stdout: string; stderr: string }>;

export type StoppedContainer = { id: string; restart: string };

const ids = (containers: StoppedContainer[]) =>
	quote(containers.map((container) => container.id));

const CONTAINER_ID = /^[0-9a-f]{12,64}$/;

export const assertContainerIds = (list: string[]) => {
	for (const id of list) {
		if (!CONTAINER_ID.test(id)) throw new Error(`Not a container id: ${id}`);
	}
};

// A container with restart=always comes back when Docker restarts, even after
// docker stop, and would then fight the managed copy for its ports.
export const stopCommand = (containers: StoppedContainer[]) =>
	`docker update --restart=no ${ids(containers)} >/dev/null && docker stop ${ids(containers)} >/dev/null`;

export const startCommand = (containers: StoppedContainer[]) =>
	[
		...containers
			.filter((container) => container.restart && container.restart !== "no")
			.map(
				(container) =>
					`docker update --restart=${quote([container.restart])} ${quote([container.id])} >/dev/null`,
			),
		`docker start ${ids(containers)} >/dev/null`,
	].join(" && ");

export const removeCommand = (containerIds: string[]) =>
	`docker rm ${quote(containerIds)}`;

export type SwitchResult =
	| { ok: true; stopped: StoppedContainer[] }
	| {
			ok: false;
			stopped: StoppedContainer[];
			error: string;
			restored: boolean;
			restoreError?: string;
	  };

const message = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/**
 * Stops the originals, deploys the managed copy, and starts the originals
 * again if the deploy fails. Only running containers are touched, so a
 * rollback never starts something that was already stopped.
 */
export const runSwitchOver = async ({
	run,
	containers,
	deploy,
}: {
	run: Runner;
	containers: StoppedContainer[];
	deploy: () => Promise<unknown>;
}): Promise<SwitchResult> => {
	assertContainerIds(containers.map((container) => container.id));
	if (containers.length > 0) await run(stopCommand(containers));
	try {
		await deploy();
		return { ok: true, stopped: containers };
	} catch (error) {
		if (containers.length === 0) {
			return { ok: false, stopped: [], error: message(error), restored: true };
		}
		try {
			await run(startCommand(containers));
			return {
				ok: false,
				stopped: containers,
				error: message(error),
				restored: true,
			};
		} catch (restoreError) {
			return {
				ok: false,
				stopped: containers,
				error: message(error),
				restored: false,
				restoreError: message(restoreError),
			};
		}
	}
};
