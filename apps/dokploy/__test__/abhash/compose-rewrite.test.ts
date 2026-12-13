import {
	envLine,
	maskLiteral,
	planHeldMove,
	setEnvVariable,
} from "@dokploy/server/services/abhash/secrets/compose-rewrite";
import { parse } from "dotenv";
import { describe, expect, it } from "vitest";

const compose = `services:
  api:
    image: app
    environment:
      DB_PASSWORD: "Xk82hfQ9zPqL"
      OTHER: Xk82hfQ9zPqL
`;

describe("planHeldMove", () => {
	it("swaps every copy of the literal in a compose file for ${NAME}", () => {
		const plan = planHeldMove({
			source: "composeFile",
			text: compose,
			value: "Xk82hfQ9zPqL",
			name: "DB_PASSWORD",
			target: "env",
		});
		expect(plan.count).toBe(2);
		expect(plan.after).toContain('DB_PASSWORD: "${DB_PASSWORD}"');
		expect(plan.after).not.toContain("Xk82hfQ9zPqL");
		expect(plan.envEntry).toEqual({
			name: "DB_PASSWORD",
			value: "Xk82hfQ9zPqL",
		});
		expect(plan.secret).toBeNull();
	});

	it("points the env at a Vault secret for the vault target", () => {
		const plan = planHeldMove({
			source: "composeFile",
			text: compose,
			value: "Xk82hfQ9zPqL",
			name: "DB_PASSWORD",
			target: "vault",
		});
		expect(plan.envEntry?.value).toBe("${{secret.DB_PASSWORD}}");
		expect(plan.secret).toEqual({ name: "DB_PASSWORD", value: "Xk82hfQ9zPqL" });
	});

	it("puts a Vault reference straight into build args", () => {
		const plan = planHeldMove({
			source: "buildArgs",
			text: "NPM_TOKEN=Xk82hfQ9zPqL\nNODE_ENV=production",
			value: "Xk82hfQ9zPqL",
			name: "NPM_TOKEN",
			target: "vault",
		});
		expect(plan.after).toBe(
			"NPM_TOKEN=${{secret.NPM_TOKEN}}\nNODE_ENV=production",
		);
		expect(plan.envEntry).toBeNull();
	});

	it("refuses the env target for build args and bad names", () => {
		const base = { text: "A=Xk82hfQ9zPqL", value: "Xk82hfQ9zPqL" };
		expect(() =>
			planHeldMove({ ...base, source: "buildArgs", name: "A", target: "env" }),
		).toThrow();
		expect(() =>
			planHeldMove({
				...base,
				source: "command",
				name: "lower",
				target: "env",
			}),
		).toThrow();
		expect(() =>
			planHeldMove({
				...base,
				source: "command",
				value: "nope",
				name: "A",
				target: "env",
			}),
		).toThrow();
	});
});

describe("env helpers", () => {
	it.each([
		"plain",
		"has space",
		"quote'inside",
		"both'\"quotes",
		"back\\slash'",
		"multi\nline",
	])("writes %j so dotenv reads it back", (value) => {
		expect(parse(envLine("NAME", value)).NAME).toBe(value);
	});

	it("replaces an existing entry or appends", () => {
		expect(setEnvVariable("A=1\nB=2\n", "B", "3")).toBe("A=1\nB=3\n");
		expect(setEnvVariable("A=1\n\n", "C", "3")).toBe("A=1\nC=3");
		expect(setEnvVariable("", "C", "3")).toBe("C=3");
	});

	it("masks the literal for display", () => {
		expect(maskLiteral("x: Xk82hfQ9zPqL", "Xk82hfQ9zPqL", "Xk82••••")).toBe(
			"x: Xk82••••",
		);
	});
});

describe("env written as KEY: value", () => {
	const env = "FIRST=1\nTOKEN: abc123\nLAST=2";

	it("replaces the line in place, the way dotenv reads it", () => {
		const next = setEnvVariable(env, "TOKEN", "xyz");
		expect(next).toBe("FIRST=1\nTOKEN=xyz\nLAST=2");
		expect(parse(next).TOKEN).toBe("xyz");
	});
});
