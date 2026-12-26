import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("reports page", () => {
  it("has no links to pages outside the repository", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src/app/reports/page.tsx"), "utf8");
    expect(source).not.toMatch(/\/calibrate|\/review/);
  });
});
