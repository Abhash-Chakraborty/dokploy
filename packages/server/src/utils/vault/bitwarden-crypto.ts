import {
	createCipheriv,
	createDecipheriv,
	createHmac,
	createPrivateKey,
	constants as cryptoConstants,
	pbkdf2Sync,
	privateDecrypt,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";

/** A Bitwarden symmetric key: AES-256-CBC key plus HMAC-SHA256 key. */
export type BitwardenKey = { encKey: Buffer; macKey: Buffer };

export const keyFromBytes = (bytes: Buffer): BitwardenKey => {
	if (bytes.length !== 64) {
		throw new Error(`Expected a 64-byte key, got ${bytes.length} bytes`);
	}
	return { encKey: bytes.subarray(0, 32), macKey: bytes.subarray(32, 64) };
};

/** RFC 5869 expand step only; Bitwarden feeds an already uniform key as the PRK. */
export const hkdfExpand = (prk: Buffer, info: string, length: number) => {
	const blocks: Buffer[] = [];
	let previous = Buffer.alloc(0);
	for (let i = 1; Buffer.concat(blocks).length < length; i++) {
		previous = createHmac("sha256", prk)
			.update(Buffer.concat([previous, Buffer.from(info), Buffer.from([i])]))
			.digest();
		blocks.push(previous);
	}
	return Buffer.concat(blocks).subarray(0, length);
};

/** derive_shareable_key from the Bitwarden SDK. */
export const deriveShareableKey = (
	secret: Buffer,
	name: string,
	info?: string,
): BitwardenKey => {
	const prk = createHmac("sha256", `bitwarden-${name}`).update(secret).digest();
	return keyFromBytes(hkdfExpand(prk, info ?? "", 64));
};

export const stretchMasterKey = (masterKey: Buffer): BitwardenKey => ({
	encKey: hkdfExpand(masterKey, "enc", 32),
	macKey: hkdfExpand(masterKey, "mac", 32),
});

export const pbkdf2MasterKey = (
	password: string,
	email: string,
	iterations: number,
) => pbkdf2Sync(password, email.trim().toLowerCase(), iterations, 32, "sha256");

/** Type 2 EncString: "2.<iv>|<ciphertext>|<mac>", AES-256-CBC then HMAC. */
export const decryptEncString = (value: string, key: BitwardenKey): Buffer => {
	const dot = value.indexOf(".");
	const type = dot > 0 ? value.slice(0, dot) : "";
	if (type !== "2") {
		throw new Error(`Unsupported encryption type ${type || "(none)"}`);
	}
	const [iv, data, mac] = value
		.slice(dot + 1)
		.split("|")
		.map((part) => Buffer.from(part, "base64"));
	if (!iv || !data || !mac) throw new Error("Malformed encrypted value");
	const expected = createHmac("sha256", key.macKey)
		.update(Buffer.concat([iv, data]))
		.digest();
	if (expected.length !== mac.length || !timingSafeEqual(expected, mac)) {
		throw new Error("The decryption key does not match this value");
	}
	const decipher = createDecipheriv("aes-256-cbc", key.encKey, iv);
	return Buffer.concat([decipher.update(data), decipher.final()]);
};

export const decryptEncText = (value: string, key: BitwardenKey) =>
	decryptEncString(value, key).toString("utf8");

/** The inverse of decryptEncString; used by tests and nothing else. */
export const encryptEncString = (
	plaintext: Buffer | string,
	key: BitwardenKey,
) => {
	const iv = randomBytes(16);
	const cipher = createCipheriv("aes-256-cbc", key.encKey, iv);
	const data = Buffer.concat([
		cipher.update(
			typeof plaintext === "string" ? Buffer.from(plaintext) : plaintext,
		),
		cipher.final(),
	]);
	const mac = createHmac("sha256", key.macKey)
		.update(Buffer.concat([iv, data]))
		.digest();
	return `2.${iv.toString("base64")}|${data.toString("base64")}|${mac.toString("base64")}`;
};

/** Type 4 EncString: RSA-2048-OAEP-SHA1, how organization keys are shared. */
export const decryptRsaEncString = (value: string, privateKeyDer: Buffer) => {
	const dot = value.indexOf(".");
	const type = value.slice(0, dot);
	if (type !== "4" && type !== "6") {
		throw new Error(`Unsupported organization key type ${type}`);
	}
	const body = value.slice(dot + 1).split("|")[0] ?? "";
	return privateDecrypt(
		{
			key: createPrivateKey({
				key: privateKeyDer,
				format: "der",
				type: "pkcs8",
			}),
			padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING,
			oaepHash: "sha1",
		},
		Buffer.from(body, "base64"),
	);
};
