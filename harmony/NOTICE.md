# Notices and Third-Party Attribution

DeepSeek Harness HarmonyOS is a community port of DeepSeek Harness for HarmonyOS. It is not
affiliated with or endorsed by the DeepSeek AI upstream team.

## DeepSeek Harness (upstream)

- Project: https://github.com/deepseek-ai/deepseek-harness
- Baseline: v0.4.1-alpha.1 (`c66d0951286d8351e85186dc50d660ae2703ba4c`)
- License: MIT (see the repository root `LICENSE` and `THIRD_PARTY_NOTICES.md`)
- The official Web UI (`@deepseek-ai/dsh-web-frontend/dist`), server packages, agent presets,
  locales and brand icon (`apps/web/public/icon-512.png`) are used unmodified except for the
  documented payload transforms applied by `harmony/scripts/collect-dsh.mjs`.

## Node.js runtime for HarmonyOS

- `@fellow99/node-bridge@0.1.0` and `@fellow99/node-runtime@24.2.0`
  (https://github.com/fellow99/ohos-node-bridge, MIT)
- Provides `libnode_bridge.so`, `libnode_host_client.so`, `libc++_shared.so` and the Node.js
  v24.2.0 `libnode.so` (arm64-v8a, ABI 137). Pinned by size and SHA-256 in
  `harmony/runtime.lock.json`.
- The payload includes `bootstrap.js` and `host.js` copied from `@fellow99/node-bridge` (MIT).

## Pure-JS compat layer

- `harmony/payload/jitless/fetch-shim.js` and `http-lazy-undici.js` are adapted from the
  OpenCode HarmonyOS port's jitless compat layer (MIT), which implements the WHATWG Fetch
  surface over Node's `node:http` / `node:https` without undici or WebAssembly. The HarmonyOS
  port adds `Headers.getSetCookie()`, spec-shaped header iterators, a forced global install
  path and a trimmed installer (`jitless/index.js`).

## Runtime payload dependencies

`harmony/scripts/collect-dsh.mjs` installs the published production dependencies of
`@deepseek-ai/dsh@0.4.1-alpha.1` from npm and prunes host-only native packages, source maps,
type declarations and sources. Each retained package keeps its own `package.json` and license
files inside `node_modules`; the full dependency license inventory of the upstream project is
in the repository root `THIRD_PARTY_NOTICES.md`. The generated payload's `manifest.json`
records the baseline, pruning audit and critical checksums.

## Local HarmonyOS additions

- Rewritten ArkTS shell (`EntryAbility`, `Index`, `DshRuntime`, `Payload`, `Ports`, `NodeMode`,
  `HostCapabilities`, ...).
- Node host entry (`harmony/payload/dsh-server.js`, `lib/env.js`, `lib/ready.js`).
- In-process search plugin `@deepseek-ai/dsh-harmonyos-tools`
  (`harmony/plugins/dsh-harmonyos-tools`) implementing `glob` and `grep` with Node's `fs` API.
- Build, verification and mobile smoke scripts in `harmony/scripts/`.

These additions are released under the MIT License, consistent with the upstream project.
