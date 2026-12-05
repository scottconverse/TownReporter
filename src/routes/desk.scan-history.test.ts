import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const route = readFileSync(join(ROOT, "src/routes/desk.scan.tsx"), "utf8");
const css = readFileSync(join(ROOT, "src/desk-astra.css"), "utf8");

describe("scan history layout (Dec 5 full walk, #10)", () => {
  it("puts the coverage line inside the opened report, not in a sixth grid cell", () => {
    const report = route.indexOf('<div className="r2-scan-report">');
    const coverage = route.indexOf("<ScanSourceCoverageList");
    const close = route.indexOf("</details>", report);
    assert.ok(report > 0, "the report container exists");
    assert.ok(coverage > report && coverage < close, "coverage renders inside the report");
    // The old wrapper sat beside the summary and is gone.
    assert.doesNotMatch(route, /<div className="r2-scan-details">\s*<ScanSourceCoverageList/);
  });

  it("sizes the last column the same in the header and the rows", () => {
    // Header and row are separate grids, so an `auto` last track was sized by
    // different content and the headings drifted off their values.
    const rule = css.match(/\.r2-scan-head[^{]*\.r2-scan-row[^{]*\{([^}]*)\}/)?.[0] ?? "";
    assert.match(rule, /grid-template-columns:[^;]*8rem;/);
    assert.doesNotMatch(rule, /grid-template-columns:[^;]*auto;/);
  });
});
