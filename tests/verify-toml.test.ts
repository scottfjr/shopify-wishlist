import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const verifyScript = join(root, "scripts/verify-toml.sh");

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function git(cwd: string, args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr || result.stdout}`,
    );
  }
}

function writeToml(dir: string, clientId: string, newline = "\n") {
  writeFileSync(
    join(dir, "shopify.app.toml"),
    `name = "Saved Items"${newline}client_id = "${clientId}"${newline}`,
  );
}

function writeTomlLine(dir: string, clientIdLine: string) {
  writeFileSync(
    join(dir, "shopify.app.toml"),
    `name = "Saved Items"\n${clientIdLine}\n`,
  );
}

function makeRepo(committedClientId: string): string {
  const dir = mkdtempSync(join(tmpdir(), "verify-toml-"));
  dirs.push(dir);
  git(dir, ["init"]);
  git(dir, ["config", "user.email", "verify-toml@example.com"]);
  git(dir, ["config", "user.name", "verify-toml"]);
  writeToml(dir, committedClientId);
  git(dir, ["add", "shopify.app.toml"]);
  git(dir, ["commit", "-m", "seed"]);
  copyFileSync(verifyScript, join(dir, "verify-toml.sh"));
  chmodSync(join(dir, "verify-toml.sh"), 0o755);
  return dir;
}

function runVerify(dir: string) {
  return spawnSync("bash", ["verify-toml.sh"], {
    cwd: dir,
    encoding: "utf8",
  });
}

describe("verify-toml client_id guard", () => {
  it("passes when the working client_id matches a non-empty HEAD value", () => {
    const dir = makeRepo("committed-public-id");
    const result = runVerify(dir);
    expect(result.status).toBe(0);
  });

  it("fails when the committed client_id is empty", () => {
    const dir = makeRepo("");
    const result = runVerify(dir);
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/client_id is empty/);
  });

  it("fails when the working client_id differs from HEAD", () => {
    const dir = makeRepo("committed-public-id");
    writeToml(dir, "different-public-id");
    const result = runVerify(dir);
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(
      /differs from HEAD|client_id differs from HEAD/,
    );
  });

  it("fails when a committed empty client_id has a trailing quoted comment", () => {
    const dir = makeRepo("placeholder");
    writeTomlLine(dir, 'client_id = "" # was "old"');
    git(dir, ["add", "shopify.app.toml"]);
    git(dir, ["commit", "-m", "empty with comment"]);
    const diff = spawnSync("git", ["diff", "HEAD", "--quiet", "--", "shopify.app.toml"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(diff.status).toBe(0);
    const result = runVerify(dir);
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/client_id is empty/);
  });

  it("passes when a committed client_id has a trailing quoted comment", () => {
    const dir = makeRepo("placeholder");
    writeTomlLine(dir, 'client_id = "abc" # was "old"');
    git(dir, ["add", "shopify.app.toml"]);
    git(dir, ["commit", "-m", "value with comment"]);
    const diff = spawnSync("git", ["diff", "HEAD", "--quiet", "--", "shopify.app.toml"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(diff.status).toBe(0);
    const result = runVerify(dir);
    expect(result.status).toBe(0);
  });

  it("passes a clean CRLF working copy of a committed TOML", () => {
    const dir = makeRepo("committed-public-id");
    git(dir, ["config", "core.autocrlf", "true"]);
    writeToml(dir, "committed-public-id", "\r\n");
    const diff = spawnSync("git", ["diff", "HEAD", "--quiet", "--", "shopify.app.toml"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(diff.status).toBe(0);
    const result = runVerify(dir);
    expect(result.status).toBe(0);
  });

  it("keeps the PowerShell guard on the same empty and HEAD checks", () => {
    const script = readFileSync(join(root, "scripts/verify-toml.ps1"), "utf8");
    expect(script).toMatch(/client_id is empty/);
    expect(script).toMatch(/client_id differs from HEAD/);
    expect(script).toMatch(/git show HEAD:shopify\.app\.toml/);
    expect(script).toMatch(/\^client_id = "\(\[\^"\]\*\)"/);
    expect(script).not.toMatch(/\^client_id = "\(\[\^"\]\*\)"\$/);
    expect(script).toMatch(/-cne/);
  });
});
