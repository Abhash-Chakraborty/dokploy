/**
 * Something a secret provider copy may need to pick up. `organizationId` is
 * null for instance-wide changes such as the master keyring.
 */
export type VaultChange = {
	organizationId: string | null;
	kind: "secret" | "keyring" | "destination";
};

type Listener = (change: VaultChange) => void;

// Route bundles each load this module; one listener list per process.
const shared = globalThis as unknown as { __abhashVaultListeners?: Listener[] };
shared.__abhashVaultListeners ??= [];
const listeners = shared.__abhashVaultListeners;

export const onVaultChange = (listener: Listener) => {
	listeners.push(listener);
	return () => {
		const index = listeners.indexOf(listener);
		if (index >= 0) listeners.splice(index, 1);
	};
};

/** Never throws: a listener's failure must not fail the change itself. */
export const emitVaultChange = (change: VaultChange) => {
	for (const listener of [...listeners]) {
		try {
			listener(change);
		} catch (error) {
			console.error("Vault change listener failed", error);
		}
	}
};
