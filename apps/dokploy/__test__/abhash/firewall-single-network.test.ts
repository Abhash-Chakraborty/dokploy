import {
	buildRules,
	resolveRuleSource,
	wouldLockOut,
} from "@dokploy/server/services/abhash/firewall/compile";
import {
	applyScript,
	render,
} from "@dokploy/server/services/abhash/firewall/render";
import { describe, expect, it } from "vitest";
import { SCENARIOS } from "./fixtures/single-network-scenarios";
import recorded from "./fixtures/single-network-v0.53.0.json";

/**
 * single-network-v0.53.0.json was written by v0.53.0 (a03deade0) from the
 * same scenarios, before any of the per-network interface work. Servers in
 * these organizations are checked for drift against the hash, so every byte
 * of the output has to stay the same.
 */
type Recorded = {
	rules: unknown[];
	ufw: string[];
	dockerBlock: string;
	dockerBlock6: string;
	hash: string;
	script: string;
	lockout: string | null;
};
const expected = recorded as Record<string, Recorded>;

describe("one network: the same firewall as v0.53.0", () => {
	it("covers every recorded scenario", () => {
		expect(SCENARIOS.map((scenario) => scenario.name).sort()).toEqual(
			Object.keys(expected).sort(),
		);
	});

	for (const scenario of SCENARIOS) {
		it(scenario.name, async () => {
			const userRules = [];
			for (const { source, ...rule } of scenario.userRules) {
				userRules.push({
					...rule,
					from: await resolveRuleSource(source, scenario.context),
				});
			}
			const rules = buildRules(scenario.context, {
				...scenario.state,
				userRules,
			});
			const before = expected[scenario.name] as Recorded;
			// No rule gains an interface, not even an empty one.
			expect(rules.every((rule) => !("interface" in rule))).toBe(true);
			expect(rules).toEqual(before.rules);
			const rendered = render(rules);
			expect(rendered.ufw).toEqual(before.ufw);
			expect(rendered.dockerBlock).toBe(before.dockerBlock);
			expect(rendered.dockerBlock6).toBe(before.dockerBlock6);
			expect(rendered.hash).toBe(before.hash);
			expect(
				applyScript(rendered, {
					rollbackSeconds: 120,
					defaultIncoming: "deny",
				}),
			).toBe(before.script);
			expect(wouldLockOut(rules, scenario.context)).toBe(before.lockout);
		});
	}
});
