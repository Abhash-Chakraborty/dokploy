import { describe, expect, it } from "vitest";
import { hstsHeader } from "@/server/hsts";

describe("hstsHeader", () => {
	it("is sent for HTTPS behind the proxy", () => {
		expect(hstsHeader("https")).toBe("max-age=31536000");
		expect(hstsHeader("HTTPS, http")).toBe("max-age=31536000");
		expect(hstsHeader(["https"])).toBe("max-age=31536000");
	});

	it("is not sent for plain HTTP", () => {
		expect(hstsHeader("http")).toBeNull();
		expect(hstsHeader(undefined)).toBeNull();
	});
});
