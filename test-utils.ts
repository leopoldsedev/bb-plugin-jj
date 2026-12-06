import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export interface Sandbox {
  dir: string;
  dataDir: string;
  repo: string;
  cleanup(): void;
}

export function jj(cwd: string, ...args: string[]): string {
  return execFileSync("jj", ["--no-pager", "--color=never", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function jjLog(cwd: string, revset: string, template: string): string {
  return jj(cwd, "log", "--no-graph", "--ignore-working-copy", "-r", revset, "-T", template).trim();
}

export function workspaceNames(cwd: string): string[] {
  return jj(cwd, "workspace", "list", "--ignore-working-copy", "-T", 'name ++ "\\n"')
    .split("\n")
    .filter(Boolean);
}

export function installJjConfig(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "jjws-config-")));
  const config = path.join(dir, "config.toml");
  writeFileSync(config, '[user]\nname = "Test"\nemail = "test@example.com"\n');
  process.env.JJ_CONFIG = config;
  return dir;
}

export function createSandbox(): Sandbox {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "jjws-")));
  const repo = path.join(dir, "project");
  const dataDir = path.join(dir, "data");
  mkdirSync(dataDir);
  jj(dir, "git", "init", repo);
  writeFileSync(path.join(repo, "README.md"), "hello\n");
  writeFileSync(path.join(repo, ".gitignore"), ".env\nsecrets/\nnode_modules/\n");
  jj(repo, "commit", "-m", "first commit");
  writeFileSync(path.join(repo, "work.txt"), "in progress\n");
  jj(repo, "describe", "-m", "checkout work");
  return { dir, dataDir, repo, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function failingForgetJj(dir: string): string {
  const real = execFileSync("sh", ["-c", "command -v jj"], { encoding: "utf8" }).trim();
  const script = path.join(dir, "jj-forget-fails");
  writeFileSync(
    script,
    `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = "forget" ]; then\n    echo "Error: simulated forget failure" >&2\n    exit 1\n  fi\ndone\nexec "${real}" "$@"\n`,
  );
  chmodSync(script, 0o755);
  return script;
}
