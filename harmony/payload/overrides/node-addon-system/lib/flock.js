/**
 * HarmonyOS single-process replacement for `@deepseek-ai/node-addon-system/flock`.
 *
 * Upstream uses a native POSIX flock addon to exclude competing DSH processes writing the same
 * JSONL session directory. A HarmonyOS app runs exactly one in-process DSH runtime, and its
 * in-process write claim already excludes every writer, so the kernel-lock request can succeed
 * without loading a glibc/musl native addon that HarmonyOS cannot dlopen.
 *
 * Mirrors the upstream web-worker replacement (`node-addon-system-flock.ts`).
 */
export async function tryLockExclusive(_fd) {
  return undefined;
}

export default { tryLockExclusive };
