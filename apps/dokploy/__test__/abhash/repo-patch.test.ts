import {
	languageOf,
	patchFile,
	unifiedDiff,
} from "@dokploy/server/services/abhash/secrets/repo-patch";
import { describe, expect, it } from "vitest";

const value = "Xk82hfQ9zPqLm3";

const patch = (path: string, content: string, name = "API_KEY") => {
	const lines = content.split("\n");
	const line = lines.findIndex((l) => l.includes(value));
	const column = (lines[line] ?? "").indexOf(value) + 1;
	return patchFile({ path, content, line: line + 1, column, value, name });
};

describe("patchFile", () => {
	it("JS: a whole string becomes process.env.NAME", () => {
		expect(patch("src/a.ts", `const key = "${value}";`)?.after).toBe(
			"const key = process.env.API_KEY;",
		);
	});

	it("JS: part of a string becomes a template literal", () => {
		expect(patch("a.js", `headers.auth = "Bearer ${value}";`)?.after).toBe(
			"headers.auth = `Bearer ${process.env.API_KEY}`;",
		);
	});

	it("Python: uses os.environ and adds import os", () => {
		const out = patch(
			"app/settings.py",
			`#!/usr/bin/env python\nimport sys\n\nKEY = "${value}"\n`,
		)?.after;
		expect(out).toBe(
			`#!/usr/bin/env python\nimport os\nimport sys\n\nKEY = os.environ["API_KEY"]\n`,
		);
	});

	it("Python: keeps an existing import and goes after __future__", () => {
		expect(patch("a.py", `import os\nKEY = '${value}'`)?.after).toBe(
			`import os\nKEY = os.environ["API_KEY"]`,
		);
		expect(
			patch("b.py", `from __future__ import annotations\nKEY = "x${value}"`)
				?.after,
		).toBe(
			`from __future__ import annotations\nimport os\nKEY = f"x{os.environ['API_KEY']}"`,
		);
	});

	it("Go: uses os.Getenv and adds the import", () => {
		const block = `package main\n\nimport (\n\t"fmt"\n)\n\nvar key = "${value}"\n`;
		expect(patch("main.go", block)?.after).toBe(
			`package main\n\nimport (\n\t"os"\n\t"fmt"\n)\n\nvar key = os.Getenv("API_KEY")\n`,
		);
		const single = `package main\n\nimport "fmt"\n\nvar key = "${value}"\n`;
		expect(patch("main.go", single)?.after).toBe(
			`package main\n\nimport (\n\t"fmt"\n\t"os"\n)\n\nvar key = os.Getenv("API_KEY")\n`,
		);
		const none = `package main\n\nvar key = "${value}"\n`;
		expect(patch("main.go", none)?.after).toBe(
			`package main\n\nimport "os"\n\nvar key = os.Getenv("API_KEY")\n`,
		);
	});

	it("YAML and compose: ${NAME}", () => {
		expect(
			patch("docker-compose.yml", `x:\n  API_KEY: "${value}"\n`)?.after,
		).toBe(`x:\n  API_KEY: "\${API_KEY}"\n`);
	});

	it("committed .env: removes the line and suggests .gitignore", () => {
		const out = patch(".env.production", `A=1\nAPI_KEY=${value}\nB=2`);
		expect(out?.after).toBe("A=1\nB=2");
		expect(out?.note).toContain(".gitignore");
		expect(languageOf(".env.example")).toBeNull();
	});

	it("skips files it can't rewrite", () => {
		expect(patch("README.md", `key ${value}`)).toBeNull();
	});
});

describe("unifiedDiff", () => {
	it("emits hunks git apply understands", () => {
		const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join(
			"\n",
		);
		const after = before
			.replace("line 2\n", "line 2\nimport os\n")
			.replace("line 15", "LINE 15");
		const diff = unifiedDiff("a.py", before, after);
		expect(diff).toContain("--- a/a.py\n+++ b/a.py\n");
		expect(diff).toContain(
			"@@ -1,5 +1,6 @@\n line 1\n line 2\n+import os\n line 3",
		);
		expect(diff).toContain(
			"@@ -12,7 +13,7 @@\n line 12\n line 13\n line 14\n-line 15\n+LINE 15\n",
		);
		expect(unifiedDiff("a", "same", "same")).toBe("");
	});
});
