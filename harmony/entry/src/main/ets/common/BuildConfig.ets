/**
 * Compile-time build configuration.
 *
 * NODE_MODE is intentionally a compile-time constant. `node::Start` can only run once per
 * process, so the Node runtime mode cannot be switched at runtime without restarting the app.
 *
 *   compat (default) -> `--jitless --expose-internals` plus the pure-JS fetch shims in the payload.
 *                       Needs no restricted ACL permission and is the mode used for phones.
 *   jit              -> native V8 JIT (and WebAssembly). Requires a signing profile that grants
 *                       ohos.permission.kernel.ALLOW_WRITABLE_CODE_MEMORY for this bundle.
 */
export class BuildConfig {
  static readonly APP_NAME: string = 'DeepSeek Harness HarmonyOS';
  static readonly APP_VERSION: string = '0.4.1';
  static readonly DSH_BASELINE: string = 'v0.4.1-alpha.1 (c66d095128)';
  static readonly NODE_MODE: string = 'compat';
}
