import {
	DISCOVER_WINDOW_MS,
	discoverCandidates,
} from "@dokploy/server/services/abhash/ci/discover";
import { describe, expect, it } from "vitest";

const now = Date.parse("2026-12-19T10:00:00Z");
const ago = (ms: number) => new Date(now - ms).toISOString();

describe("discoverCandidates", () => {
	const repos = [
		{ fullName: "Acme/new-repo", archived: false, pushedAt: ago(60_000) },
		{ fullName: "Acme/known", archived: false, pushedAt: ago(60_000) },
		{
			fullName: "Acme/old",
			archived: false,
			pushedAt: ago(DISCOVER_WINDOW_MS + 1),
		},
		{ fullName: "Acme/archived", archived: true, pushedAt: ago(60_000) },
		{ fullName: "Acme/never-pushed", archived: false, pushedAt: null },
	];

	it("keeps only recent, live repositories that aren't registered", () => {
		const out = discoverCandidates(repos, ["acme/KNOWN"], now);
		expect(out.map((r) => r.fullName)).toEqual(["Acme/new-repo"]);
	});

	it("returns nothing when every repository is registered", () => {
		const all = repos.map((r) => r.fullName);
		expect(discoverCandidates(repos, all, now)).toEqual([]);
	});
});
