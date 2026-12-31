# Generated runtime payload

This directory is produced by `harmony/scripts/collect-dsh.mjs --apply` and is not edited by hand.

It contains:

- `node_modules/@deepseek-ai/dsh` and the pruned production dependency tree of
  `@deepseek-ai/dsh@0.4.1-alpha.1` (including `@deepseek-ai/dsh-web-frontend/dist`);
- `dsh-server.js`, `bootstrap.js`, `host.js`, `lib/` and `jitless/` — the Node host entry and
  the pure-JS compat layer for `--jitless` mode;
- `harmony.patch.yml` — the HarmonyOS overlay that selects the direct-tool `standard` agent preset;
- `node_modules/@deepseek-ai/dsh-harmonyos-tools` — in-process `glob` / `grep` tools;
- `manifest.json` — baseline, pruning audit, transforms and critical SHA-256 checksums.

See `harmony/README.md` for architecture, build steps and verification.
