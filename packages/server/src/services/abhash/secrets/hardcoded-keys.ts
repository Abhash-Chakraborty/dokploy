import { getSetting, setSetting } from "../flags";
import {
	type HeldSource,
	type MoveTarget,
	targetsFor,
} from "./compose-rewrite";
import {
	assignedName,
	findHardcodedSecrets,
	fingerprint,
	rotationUrl,
	secretRuleLabel,
	suggestVariableName,
} from "./detect";
import type { RepoFinding, RepoScan } from "./repo-scan";

export type KeyServiceType = "application" | "compose";

export type HeldTexts = Partial<Record<HeldSource, string | null>>;

export const HELD_LABEL: Record<HeldSource, string> = {
	composeFile: "Compose file",
	buildArgs: "Build arguments",
	command: "Command",
	env: "Environment",
};

const HELD_FILENAME: Record<HeldSource, string> = {
	composeFile: "docker-compose.yml",
	buildArgs: "build-args.env",
	command: "command.sh",
	env: "service.env",
};

export type KeyFinding = {
	id: string;
	kind: "held" | "repo";
	source: HeldSource | "repo";
	path: string;
	line: number;
	column: number;
	rule: string;
	ruleLabel: string;
	preview: string;
	suggestedName: string;
	targets: MoveTarget[];
	rotateUrl: string | null;
};

type HeldHit = KeyFinding & { value: string; text: string };

const findingId = (parts: (string | number)[]) =>
	fingerprint(parts.join("\u0000"));

/**
 * Literals in the text Dokploy keeps for a service. Env is where values
 * belong, so there only provider keys count, as a nudge toward the Vault.
 */
export const heldHits = (texts: HeldTexts): HeldHit[] =>
	(Object.keys(HELD_FILENAME) as HeldSource[]).flatMap((source) => {
		// The service's own variables are where a moved key belongs: they are
		// encrypted at rest and masked in the UI, so they aren't "hard-coded".
		if (source === "env") return [];
		const text = texts[source];
		if (!text) return [];
		return findHardcodedSecrets(text, HELD_FILENAME[source])
			.filter(
				(hit) =>
					source !== "env" ||
					(hit.rule !== "generic-secret" && hit.rule !== "url-password"),
			)
			.map((hit) => ({
				id: findingId([source, hit.line, fingerprint(hit.value)]),
				kind: "held" as const,
				source,
				path: HELD_LABEL[source],
				line: hit.line,
				column: hit.column,
				rule: hit.rule,
				ruleLabel: secretRuleLabel(hit.rule),
				preview: hit.preview,
				suggestedName: suggestVariableName(hit.rule, assignedName(text, hit)),
				targets: targetsFor(source),
				rotateUrl: rotationUrl(hit.rule) ?? null,
				value: hit.value,
				text,
			}));
	});

export const publicFinding = ({
	value: _value,
	text: _text,
	...finding
}: HeldHit): KeyFinding => finding;

export const repoFindingView = (f: RepoFinding): KeyFinding => ({
	id: findingId(["repo", f.path, f.line, f.fingerprint]),
	kind: "repo",
	source: "repo",
	path: f.path,
	line: f.line,
	column: f.column,
	rule: f.rule,
	ruleLabel: secretRuleLabel(f.rule),
	preview: f.preview,
	suggestedName: suggestVariableName(f.rule, f.name),
	targets: ["env"],
	rotateUrl: rotationUrl(f.rule) ?? null,
});

export type StoredRepoScan = RepoScan & {
	branch: string;
	repository: string;
	scannedAt: string;
};

const scanKey = (type: KeyServiceType, id: string) =>
	`secrets.repo-scan:${type}:${id}`;

export const getRepoScan = (type: KeyServiceType, id: string) =>
	getSetting<StoredRepoScan | null>(scanKey(type, id), null);

export const saveRepoScan = (
	type: KeyServiceType,
	id: string,
	scan: StoredRepoScan,
	userId?: string,
) => setSetting(scanKey(type, id), scan, userId);

export const dropRepoFinding = async (
	type: KeyServiceType,
	id: string,
	findingId: string,
) => {
	const scan = await getRepoScan(type, id);
	if (!scan) return;
	await setSetting(scanKey(type, id), {
		...scan,
		findings: scan.findings.filter((f) => repoFindingView(f).id !== findingId),
	});
};
