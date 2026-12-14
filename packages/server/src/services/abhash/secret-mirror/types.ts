import type { VaultProviderConfig } from "../../../db/schema";
import type { MirrorItem } from "./items";

export type MirrorTarget = { id: string; name: string };

/** What a provider must do for Dokploy to keep a copy in it. */
export interface MirrorWriter<
	C extends VaultProviderConfig = VaultProviderConfig,
> {
	/** Places items can go, e.g. the 1Password vaults the token can write to. */
	listTargets(config: C): Promise<MirrorTarget[]>;
	/** Writes a throwaway item and removes it, to prove write access. */
	testWrite(config: C, target: string): Promise<void>;
	/** Creates or replaces the item; returns the provider's id for it. */
	upsert(
		config: C,
		target: string,
		item: MirrorItem,
		remoteId: string | null,
	): Promise<string>;
	/** Takes an item Dokploy no longer has out of the way, recoverably if the provider allows. */
	remove(config: C, target: string, remoteId: string): Promise<void>;
}

export class MirrorItemNotFound extends Error {}
