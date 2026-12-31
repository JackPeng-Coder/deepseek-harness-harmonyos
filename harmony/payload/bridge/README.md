# Node bridge bootstrap

`bootstrap.js` and `host.js` are copied from `@fellow99/node-bridge@0.1.0` (MIT) and are placed
into the generated payload by `scripts/collect-dsh.mjs`. The ArkTS side passes `bootstrap.js` as
`scriptPath`; it resolves `NODE_BRIDGE_ENTRY` (`dsh-server.js`) inside the read-only `resfile/dsh`
root and loads it in the in-process Node runtime.

Do not edit these files by hand; update them from the pinned `@fellow99/node-bridge` package.
