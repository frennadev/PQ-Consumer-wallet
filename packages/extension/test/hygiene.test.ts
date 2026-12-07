// Threat model K3: the extension writes nothing to the console, so secrets cannot reach logs or
// crash reports that way. If logging is ever added, route it through a redactor first and
// update this test.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const SRC = resolve(__dirname, "../src");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.tsx?$/.test(f) ? [join(dir, f)] : []));

describe("logging hygiene", () => {
  it.each(files(SRC).map((f) => [f.slice(SRC.length + 1), f]))("%s has no console calls", (_, f) => {
    expect(readFileSync(f, "utf8")).not.toMatch(/\bconsole\s*\./);
  });
});
