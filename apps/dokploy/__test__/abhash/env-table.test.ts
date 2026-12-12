import { describe, expect, it } from "vitest";
import {
	diffEnv,
	fillMaskedValues,
	hasMaskedValues,
	looksLikeDotenv,
	MASKED_ENV_VALUE,
	mergeEnvPairs,
	newPairRow,
	pairRows,
	parseDotenvPaste,
	parseEnvRows,
	readSecretMarker,
	secretKeysFor,
	serializeEnvRows,
	withSecretMarker,
} from "~/components/abhash/env-table/env-rows";

const sample = [
	"# database",
	"DATABASE_URL=postgres://app:pw@db:5432/app",
	"",
	"export NODE_ENV=production",
	'GREETING="hello world" # shown on the home page',
	"SINGLE='it is ${NOT_EXPANDED}'",
	'PRIVATE_KEY="-----BEGIN KEY-----',
	"abc",
	'-----END KEY-----"',
	"SHARED=${{project.API_URL}}",
	"  SPACED = value  ",
	"not a pair",
].join("\n");

describe("env rows", () => {
	it("roundtrips untouched text byte for byte", () => {
		expect(serializeEnvRows(parseEnvRows(sample))).toBe(sample);
		expect(serializeEnvRows(parseEnvRows(""))).toBe("");
		expect(serializeEnvRows(parseEnvRows("A=1\n"))).toBe("A=1\n");
	});

	it("parses keys, values, quotes and multiline values", () => {
		const pairs = pairRows(parseEnvRows(sample));
		const byKey = Object.fromEntries(pairs.map((row) => [row.key, row]));
		expect(byKey.NODE_ENV?.value).toBe("production");
		expect(byKey.GREETING?.value).toBe("hello world");
		expect(byKey.GREETING?.comment).toBe("# shown on the home page");
		expect(byKey.SINGLE?.quote).toBe("'");
		expect(byKey.PRIVATE_KEY?.value).toBe(
			"-----BEGIN KEY-----\nabc\n-----END KEY-----",
		);
		expect(byKey.SPACED?.value).toBe("value");
		expect(pairs).toHaveLength(7);
	});

	it("serializes edits with safe quoting and keeps other lines", () => {
		const rows = parseEnvRows(sample).map((row) =>
			row.kind === "pair" && row.key === "NODE_ENV"
				? { ...row, value: "has space" }
				: row,
		);
		rows.push(newPairRow("NEW", 'say "hi"'));
		const text = serializeEnvRows(rows);
		expect(text).toContain('NODE_ENV="has space"');
		expect(text).toContain(`NEW='say "hi"'`);
		expect(text).toContain("# database");
		expect(text).toContain("not a pair");
		const again = pairRows(parseEnvRows(text));
		expect(again.find((row) => row.key === "NEW")?.value).toBe('say "hi"');
	});

	it("reads a pasted .env", () => {
		const pasted = "A=1\r\nB='two'\r\n# skip\r\nC=\"x y\"";
		expect(parseDotenvPaste(pasted)).toEqual([
			{ key: "A", value: "1" },
			{ key: "B", value: "two" },
			{ key: "C", value: "x y" },
		]);
		expect(looksLikeDotenv("A=1")).toBe(true);
		expect(looksLikeDotenv("just a value")).toBe(false);
	});

	it("diffs added, changed and removed keys", () => {
		const diff = diffEnv("A=1\nB=2\nC=3", "A=1\nB=20\nD=4");
		expect(diff.added).toEqual([{ key: "D", after: "4" }]);
		expect(diff.changed).toEqual([{ key: "B", before: "2", after: "20" }]);
		expect(diff.removed).toEqual([{ key: "C", before: "3" }]);
	});

	it("does not count masked values as changes", () => {
		const diff = diffEnv("A=secret", `A=${MASKED_ENV_VALUE}`);
		expect(diff.changed).toEqual([]);
	});

	it("fills masked values from revealed text", () => {
		const revealed = "A='one two'\nB=2\nC=3";
		const masked = `A=${MASKED_ENV_VALUE}\nB=${MASKED_ENV_VALUE}\nC=${MASKED_ENV_VALUE}`;
		expect(hasMaskedValues(masked)).toBe(true);
		expect(fillMaskedValues(masked, revealed)).toBe(revealed);
		const edited = `A=${MASKED_ENV_VALUE}\nB=changed\nNEW=x`;
		expect(fillMaskedValues(edited, revealed)).toBe(
			"A='one two'\nB=changed\nNEW=x",
		);
	});

	it("merges incoming pairs", () => {
		const rows = parseEnvRows("A=1\nB=2");
		const keep = mergeEnvPairs(
			rows,
			[
				{ key: "A", value: "9" },
				{ key: "C", value: "3" },
			],
			"keep",
		);
		expect(keep).toMatchObject({ added: 1, skipped: 1, updated: 0 });
		expect(serializeEnvRows(keep.rows)).toBe("A=1\nB=2\nC=3");
		const over = mergeEnvPairs(rows, [{ key: "A", value: "9" }], "overwrite");
		expect(serializeEnvRows(over.rows)).toBe("A=9\nB=2");
	});
});

describe("secret flags", () => {
	it("defaults to names that look secret", () => {
		const rows = parseEnvRows("API_TOKEN=x\nPORT=3000\nDB_PASSWORD=y");
		expect([...secretKeysFor(rows)].sort()).toEqual([
			"API_TOKEN",
			"DB_PASSWORD",
		]);
	});

	it("writes a comment marker only when flags differ from the default", () => {
		const rows = parseEnvRows("API_TOKEN=x\nPORT=3000");
		expect(
			serializeEnvRows(withSecretMarker(rows, new Set(["API_TOKEN"]))),
		).toBe("API_TOKEN=x\nPORT=3000");
		const marked = serializeEnvRows(
			withSecretMarker(rows, new Set(["API_TOKEN", "PORT"])),
		);
		expect(marked).toBe(
			"# dokploy:secret=API_TOKEN,PORT\nAPI_TOKEN=x\nPORT=3000",
		);
		expect(readSecretMarker(marked)).toEqual(new Set(["API_TOKEN", "PORT"]));
		const reparsed = parseEnvRows(marked);
		expect([...secretKeysFor(reparsed)].sort()).toEqual(["API_TOKEN", "PORT"]);
		expect(pairRows(reparsed)).toHaveLength(2);
		const cleared = serializeEnvRows(
			withSecretMarker(reparsed, new Set(["API_TOKEN"])),
		);
		expect(cleared).toBe("API_TOKEN=x\nPORT=3000");
	});
});

describe("secret-looking names", () => {
	it("treats connection strings as secret and plain settings as not", async () => {
		const { isLikelySecretKey } = await import(
			"~/components/abhash/env-table/env-rows"
		);
		for (const key of [
			"DATABASE_URL",
			"REDIS_URL",
			"MONGO_URI",
			"PG_CONNECTION_STRING",
			"SMTP_URL",
		])
			expect(isLikelySecretKey(key)).toBe(true);
		for (const key of ["PORT", "NODE_ENV", "PUBLIC_SITE_URL", "LOG_LEVEL"])
			expect(isLikelySecretKey(key)).toBe(false);
	});
});
