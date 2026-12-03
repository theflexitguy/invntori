import { ToolError, type ToolArgs } from "@/lib/mcp/types";

export function optString(args: ToolArgs, key: string): string | undefined {
  const v = args[key];
  if (v == null) return undefined;
  if (typeof v !== "string") throw new ToolError(`"${key}" must be a string.`);
  const trimmed = v.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function reqString(args: ToolArgs, key: string): string {
  const v = optString(args, key);
  if (!v) throw new ToolError(`"${key}" is required.`);
  if (v.includes("/")) throw new ToolError(`"${key}" must not contain "/".`);
  return v;
}

export function optNumber(args: ToolArgs, key: string): number | undefined {
  const v = args[key];
  if (v == null || v === "") return undefined;
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new ToolError(`"${key}" must be a number.`);
  return n;
}

export function optInt(args: ToolArgs, key: string): number | undefined {
  const n = optNumber(args, key);
  return n == null ? undefined : Math.trunc(n);
}

export function reqInt(args: ToolArgs, key: string): number {
  const n = optInt(args, key);
  if (n == null) throw new ToolError(`"${key}" is required.`);
  return n;
}

export function optBool(args: ToolArgs, key: string): boolean | undefined {
  const v = args[key];
  if (v == null) return undefined;
  if (typeof v !== "boolean") throw new ToolError(`"${key}" must be true or false.`);
  return v;
}

export function optArray(args: ToolArgs, key: string): unknown[] | undefined {
  const v = args[key];
  if (v == null) return undefined;
  if (!Array.isArray(v)) throw new ToolError(`"${key}" must be an array.`);
  return v;
}

export function optStringArray(args: ToolArgs, key: string): string[] | undefined {
  const arr = optArray(args, key);
  if (!arr) return undefined;
  if (!arr.every((v) => typeof v === "string")) throw new ToolError(`"${key}" must be an array of strings.`);
  return arr as string[];
}

export function optRecord(args: ToolArgs, key: string): Record<string, unknown> | undefined {
  const v = args[key];
  if (v == null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) throw new ToolError(`"${key}" must be an object.`);
  return v as Record<string, unknown>;
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function optDateKey(args: ToolArgs, key: string): string | undefined {
  const v = optString(args, key);
  if (v && !DATE_KEY.test(v)) throw new ToolError(`"${key}" must be YYYY-MM-DD.`);
  return v;
}

export function limitArg(args: ToolArgs, fallback = 100, max = 500): number {
  const n = optInt(args, "limit") ?? fallback;
  return Math.min(Math.max(n, 1), max);
}

/** Firestore Timestamps → ISO strings so results are plain JSON. */
export function toPlain(value: unknown): unknown {
  if (value == null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(toPlain);
  const maybe = value as { toDate?: unknown };
  if (typeof maybe.toDate === "function") return (maybe.toDate as () => Date).call(value).toISOString();
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, toPlain(v)]));
}

export const schema = {
  string: (description: string) => ({ type: "string", description }),
  number: (description: string) => ({ type: "number", description }),
  integer: (description: string) => ({ type: "integer", description }),
  boolean: (description: string) => ({ type: "boolean", description }),
  enumOf: (values: readonly string[], description: string) => ({ type: "string", enum: values, description }),
};
