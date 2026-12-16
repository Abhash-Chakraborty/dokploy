import type { Destination } from "../../destination";
import { recoveryRecipient } from "../recovery";
import { isAgeRecipient } from "./age";

export class NoMasterKey extends Error {
	constructor() {
		super(
			"This destination encrypts backups with the master key, but no master key is set up. Set it up under Settings > Recovery, or turn encryption off for this destination.",
		);
	}
}

/**
 * The public key a destination's backups are locked to, or null when it
 * doesn't encrypt with age. A destination set to encrypt never falls back to
 * uploading in the clear: without a usable key the backup fails.
 */
export const backupRecipient = async (
	destination: Pick<
		Destination,
		"destinationId" | "ageEncryption" | "ageRecipient"
	>,
): Promise<string | null> => {
	if (!destination.ageEncryption) return null;
	const own = destination.ageRecipient?.trim();
	if (own) {
		if (!isAgeRecipient(own)) {
			throw new Error(
				"This destination's own encryption key is not a valid age public key",
			);
		}
		return own;
	}
	const master = await recoveryRecipient(destination.destinationId);
	if (!master) throw new NoMasterKey();
	return master;
};
