import { loadCredentialEncryption } from "./credentials";

export * from "./credentials";
export * from "./crypto";
export * from "./events";
export * from "./keyring";
export * from "./layers";
export * from "./secrets";
export * from "./usage";

/** Called once at startup, before anything reads or writes a credential. */
export const initAbhashVault = async () => {
	await loadCredentialEncryption();
};
