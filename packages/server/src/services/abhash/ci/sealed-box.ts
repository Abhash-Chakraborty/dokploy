import nacl from "tweetnacl";

const MASK = (1n << 64n) - 1n;

const IV = [
	0x6a09e667f3bcc908n,
	0xbb67ae8584caa73bn,
	0x3c6ef372fe94f82bn,
	0xa54ff53a5f1d36f1n,
	0x510e527fade682d1n,
	0x9b05688c2b3e6c1fn,
	0x1f83d9abfb41bd6bn,
	0x5be0cd19137e2179n,
];

const SIGMA = [
	[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
	[14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
	[11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
	[7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
	[9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
	[2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
	[12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
	[13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
	[6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
	[10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
] as const;

const rotr = (x: bigint, n: bigint) => ((x >> n) | (x << (64n - n))) & MASK;

const compress = (h: bigint[], block: Uint8Array, t: bigint, last: boolean) => {
	const v = [...h, ...IV] as bigint[];
	v[12] = (v[12] as bigint) ^ (t & MASK);
	v[13] = (v[13] as bigint) ^ (t >> 64n);
	if (last) v[14] = (v[14] as bigint) ^ MASK;
	const view = new DataView(block.buffer, block.byteOffset, 128);
	const m = Array.from({ length: 16 }, (_, i) =>
		view.getBigUint64(i * 8, true),
	);
	const g = (
		a: number,
		b: number,
		c: number,
		d: number,
		x: bigint,
		y: bigint,
	) => {
		v[a] = ((v[a] as bigint) + (v[b] as bigint) + x) & MASK;
		v[d] = rotr((v[d] as bigint) ^ (v[a] as bigint), 32n);
		v[c] = ((v[c] as bigint) + (v[d] as bigint)) & MASK;
		v[b] = rotr((v[b] as bigint) ^ (v[c] as bigint), 24n);
		v[a] = ((v[a] as bigint) + (v[b] as bigint) + y) & MASK;
		v[d] = rotr((v[d] as bigint) ^ (v[a] as bigint), 16n);
		v[c] = ((v[c] as bigint) + (v[d] as bigint)) & MASK;
		v[b] = rotr((v[b] as bigint) ^ (v[c] as bigint), 63n);
	};
	for (let round = 0; round < 12; round++) {
		const s = SIGMA[round % 10] as readonly number[];
		const w = (i: number) => m[s[i] as number] as bigint;
		g(0, 4, 8, 12, w(0), w(1));
		g(1, 5, 9, 13, w(2), w(3));
		g(2, 6, 10, 14, w(4), w(5));
		g(3, 7, 11, 15, w(6), w(7));
		g(0, 5, 10, 15, w(8), w(9));
		g(1, 6, 11, 12, w(10), w(11));
		g(2, 7, 8, 13, w(12), w(13));
		g(3, 4, 9, 14, w(14), w(15));
	}
	for (let i = 0; i < 8; i++) {
		h[i] = (h[i] as bigint) ^ (v[i] as bigint) ^ (v[i + 8] as bigint);
	}
};

/**
 * Unkeyed BLAKE2b with a chosen digest length. Node's crypto only offers the
 * 64-byte variant, and a sealed box derives its nonce from a 24-byte one.
 */
export const blake2b = (input: Uint8Array, outlen = 64): Uint8Array => {
	if (outlen < 1 || outlen > 64)
		throw new Error("BLAKE2b output is 1-64 bytes");
	const h = [...IV];
	h[0] = (h[0] as bigint) ^ 0x01010000n ^ BigInt(outlen);
	let offset = 0;
	while (input.length - offset > 128) {
		compress(
			h,
			input.subarray(offset, offset + 128),
			BigInt(offset + 128),
			false,
		);
		offset += 128;
	}
	const last = new Uint8Array(128);
	last.set(input.subarray(offset));
	compress(h, last, BigInt(input.length), true);
	const out = new Uint8Array(64);
	const view = new DataView(out.buffer);
	for (const [i, word] of h.entries()) view.setBigUint64(i * 8, word, true);
	return out.slice(0, outlen);
};

const sealNonce = (
	ephemeralPublic: Uint8Array,
	recipientPublic: Uint8Array,
) => {
	const both = new Uint8Array(64);
	both.set(ephemeralPublic);
	both.set(recipientPublic, 32);
	return blake2b(both, nacl.box.nonceLength);
};

/** libsodium's crypto_box_seal, which GitHub expects for Actions secrets. */
export const sealedBox = (
	message: Uint8Array,
	recipientPublic: Uint8Array,
): Uint8Array => {
	if (recipientPublic.length !== nacl.box.publicKeyLength)
		throw new Error("Not a Curve25519 public key");
	const ephemeral = nacl.box.keyPair();
	const box = nacl.box(
		message,
		sealNonce(ephemeral.publicKey, recipientPublic),
		recipientPublic,
		ephemeral.secretKey,
	);
	const out = new Uint8Array(32 + box.length);
	out.set(ephemeral.publicKey);
	out.set(box, 32);
	ephemeral.secretKey.fill(0);
	return out;
};

export const openSealedBox = (
	sealed: Uint8Array,
	recipient: { publicKey: Uint8Array; secretKey: Uint8Array },
): Uint8Array | null => {
	if (sealed.length < 32 + nacl.box.overheadLength) return null;
	const ephemeralPublic = sealed.subarray(0, 32);
	// tweetnacl 0.14 answers false, not null, for a box it can't open.
	return (
		nacl.box.open(
			sealed.subarray(32),
			sealNonce(ephemeralPublic, recipient.publicKey),
			ephemeralPublic,
			recipient.secretKey,
		) || null
	);
};

/** Encrypts a secret value for a repository's Actions public key (base64). */
export const encryptForGithub = (
	value: string,
	base64PublicKey: string,
): string =>
	Buffer.from(
		sealedBox(
			new TextEncoder().encode(value),
			new Uint8Array(Buffer.from(base64PublicKey, "base64")),
		),
	).toString("base64");

export const boxKeyPair = (): {
	publicKey: Uint8Array;
	secretKey: Uint8Array;
} => nacl.box.keyPair();
