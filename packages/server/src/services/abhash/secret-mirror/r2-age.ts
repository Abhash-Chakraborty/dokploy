import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	armor,
	Decrypter,
	Encrypter,
	generateIdentity,
	identityToRecipient,
} from "age-encryption";
import { quote } from "shell-quote";
import { getS3Credentials } from "../../../utils/backups/utils";
import { execAsync } from "../../../utils/process/execAsync";
import type { Destination } from "../../destination";
import type { MirrorItem } from "./items";
import type { MirrorWriter } from "./types";

export type AgeCopyConfig = { destination: Destination; recipient: string };

/** Folder in the bucket, kept apart from the backups themselves. */
export const RECOVERY_FOLDER = "dokploy-recovery";

const RECIPIENT = /^age1[02-9ac-hj-np-z]{58}$/;

export const isAgeRecipient = (value: string) => RECIPIENT.test(value.trim());

/** A new key pair. The caller shows the identity once and keeps only the recipient. */
export const newAgeKeyPair = async () => {
	const identity = await generateIdentity();
	return { identity, recipient: await identityToRecipient(identity) };
};

/** "secret:abc" becomes "secret-abc.json.age": readable names, no odd characters. */
export const objectName = (itemKey: string) =>
	`${itemKey.replace(/[^A-Za-z0-9._-]+/g, "-")}.json.age`;

/** The JSON a restore reads: field names map to values, with the notes alongside. */
export const itemDocument = (item: MirrorItem) => ({
	title: item.title,
	tags: item.tags,
	notes: item.notes,
	fields: Object.fromEntries(item.fields.map((f) => [f.id, f.value])),
});

/** Armored, so `age -d` reads it and it survives being opened in a text editor. */
export const encryptItem = async (item: MirrorItem, recipient: string) => {
	const encrypter = new Encrypter();
	encrypter.addRecipient(recipient.trim());
	const sealed = await encrypter.encrypt(
		`${JSON.stringify(itemDocument(item), null, 2)}\n`,
	);
	return armor.encode(sealed);
};

/** The reverse of encryptItem, for a restore that runs inside Dokploy. */
export const decryptItem = async (
	identity: string,
	armored: string,
): Promise<ReturnType<typeof itemDocument>> => {
	const decrypter = new Decrypter();
	decrypter.addIdentity(identity.trim());
	return JSON.parse(await decrypter.decrypt(armor.decode(armored), "text"));
};

const remote = (destination: Destination, name: string) =>
	quote([`:s3:${destination.bucket}/${RECOVERY_FOLDER}/${name}`]);

const flags = (destination: Destination) =>
	getS3Credentials(destination).join(" ");

// rclone's stderr names the bucket and the reason, never the keys, which only
// appear in the command line that execAsync already leaves out of its message.
const bucketError = (action: string, error: unknown) => {
	const lines = String((error as { stderr?: string } | undefined)?.stderr ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	// rclone ends with a generic summary; the line naming the cause says ERROR
	// or Failed.
	const stderr =
		[...lines].reverse().find((line) => /ERROR|Failed/i.test(line)) ??
		lines.at(-1) ??
		"";
	const reason =
		stderr || (error instanceof Error ? error.message : String(error));
	return new Error(`Could not ${action} in the backup bucket: ${reason}`);
};

const upload = async (destination: Destination, name: string, body: string) => {
	const dir = await mkdtemp(join(tmpdir(), "dokploy-copy-"));
	try {
		const file = join(dir, name);
		// Only ciphertext touches the disk, and only for the length of the upload.
		await writeFile(file, body, { mode: 0o600 });
		await execAsync(
			`rclone copyto ${flags(destination)} ${quote([file])} ${remote(destination, name)}`,
			{ timeout: 120_000 },
		);
	} catch (error) {
		throw bucketError("write", error);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
};

const deleteObject = async (destination: Destination, name: string) => {
	try {
		await execAsync(
			`rclone deletefile ${flags(destination)} ${remote(destination, name)}`,
			{ timeout: 60_000 },
		);
	} catch (error) {
		const text = String((error as { stderr?: string })?.stderr ?? "");
		// Already gone is what remove wants.
		if (/not found|doesn't exist|NoSuchKey/i.test(text)) return;
		throw bucketError("delete", error);
	}
};

export const ageCopyWriter: MirrorWriter<AgeCopyConfig> = {
	async listTargets({ destination }) {
		return [{ id: destination.destinationId, name: destination.name }];
	},

	async testWrite({ destination, recipient }) {
		const name = `probe-${randomBytes(6).toString("hex")}.json.age`;
		const body = await encryptItem(
			{
				key: "probe",
				title: "Dokploy write check",
				notes: "",
				tags: [],
				fields: [],
			},
			recipient,
		);
		await upload(destination, name, body);
		await deleteObject(destination, name);
	},

	async upsert({ destination, recipient }, _target, item) {
		const name = objectName(item.key);
		await upload(destination, name, await encryptItem(item, recipient));
		return name;
	},

	async remove({ destination }, _target, remoteId) {
		await deleteObject(destination, remoteId);
	},
};
