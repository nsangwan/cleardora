export function isTestRuntime(): boolean {
  const metaEnv = (
    import.meta as unknown as { env?: { VITEST?: unknown; MODE?: string } }
  ).env;
  if (metaEnv?.VITEST || metaEnv?.MODE === "test") {
    return true;
  }
  const g = globalThis as Record<string, unknown>;
  if (g.__vitest_worker__ || g.__vitest_environment__) {
    return true;
  }
  if (
    typeof process !== "undefined" &&
    (process.env?.VITEST || process.env?.NODE_ENV === "test")
  ) {
    return true;
  }
  return false;
}
