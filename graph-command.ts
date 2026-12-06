export class CommandError extends Error {}

export function tokenizeCommand(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let quote: "'" | '"' | null = null;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]!;
    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "\\" && index + 1 < input.length && /["\\$`]/.test(input[index + 1]!)) {
        current += input[index + 1];
        index += 1;
      } else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      hasToken = true;
      continue;
    }
    if (char === "\\" && index + 1 < input.length) {
      current += input[index + 1];
      hasToken = true;
      index += 1;
      continue;
    }
    if (/\s/.test(char)) {
      if (hasToken) tokens.push(current);
      current = "";
      hasToken = false;
      continue;
    }
    if (/[|;&<>()]/.test(char)) {
      throw new CommandError(`Shell syntax "${char}" is not supported; configure a single jj log command.`);
    }
    current += char;
    hasToken = true;
  }

  if (quote) throw new CommandError("The configured command has an unterminated quote.");
  if (hasToken) tokens.push(current);
  return tokens;
}

export function parseConfiguredCommand(input: string): string[] {
  const tokens = tokenizeCommand(input.trim());
  if (tokens[0] === "jj") tokens.shift();
  if (tokens.length === 0) throw new CommandError("The configured command is empty.");
  if (tokens[0]!.startsWith("-")) {
    throw new CommandError("Start the command with `log` or a jj alias, e.g. `jj log -r 'all()'`.");
  }
  return tokens;
}

const DROPPED_FLAGS = new Set([
  "-G",
  "--no-graph",
  "-p",
  "--patch",
  "-s",
  "--summary",
  "--stat",
  "--types",
  "--name-only",
  "--git",
  "--color-words",
  "--count",
  "--reversed",
  "--ignore-all-space",
  "--ignore-space-change",
]);

const DROPPED_OPTIONS = new Set(["-T", "--template", "--tool", "--context", "--color"]);

export function sanitizeLogArgs(args: readonly string[]): string[] {
  if (args[0] !== "log") {
    throw new CommandError(`The command must run \`jj log\` (directly or via an alias), got \`jj ${args[0] ?? ""}\`.`);
  }
  const result = ["log"];
  let passthrough = false;

  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index]!;
    if (passthrough) {
      result.push(arg);
      continue;
    }
    if (arg === "--") {
      passthrough = true;
      result.push(arg);
      continue;
    }
    if (DROPPED_FLAGS.has(arg)) continue;
    if (DROPPED_OPTIONS.has(arg)) {
      index += 1;
      continue;
    }
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq > 0 && DROPPED_OPTIONS.has(arg.slice(0, eq))) continue;
    if (arg.startsWith("-T") && arg.length > 2) continue;
    result.push(arg);
  }

  return result;
}
