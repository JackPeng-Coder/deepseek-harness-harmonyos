import { abilityAccessCtrl, bundleManager, Permissions } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { BuildConfig } from './BuildConfig';
import { Names } from './Constants';
import { Log } from './Log';

export const NODE_MODE_JIT: string = 'jit';
export const NODE_MODE_COMPAT: string = 'compat';

const BASE_FLAGS: string = '--no-verify-heap';
const JITLESS_FLAG: string = '--jitless';
// DSH reaches Node's internal ESM/CJS loader through `node-addon-require-builtin`; the HarmonyOS
// payload replaces that native addon with a JS shim backed by Node's `--expose-internals` flag.
const EXPOSE_INTERNALS_FLAG: string = '--expose-internals';
const ACL_WRITABLE_CODE_MEMORY: string = 'ohos.permission.kernel.ALLOW_WRITABLE_CODE_MEMORY';

export class AclProbe {
  readonly granted: boolean;
  readonly detail: string;

  constructor(granted: boolean, detail: string) {
    this.granted = granted;
    this.detail = detail;
  }
}

export class NodeModeDecision {
  readonly mode: string;
  readonly reason: string;
  readonly acl: AclProbe;

  constructor(mode: string, reason: string, acl: AclProbe) {
    this.mode = mode;
    this.reason = reason;
    this.acl = acl;
  }

  isCompat(): boolean {
    return this.mode === NODE_MODE_COMPAT;
  }

  flags(): string {
    return this.isCompat()
      ? BASE_FLAGS + ' ' + JITLESS_FLAG + ' ' + EXPOSE_INTERNALS_FLAG
      : BASE_FLAGS + ' ' + EXPOSE_INTERNALS_FLAG;
  }

  describe(): string {
    return 'mode=' + this.mode + ' (' + this.reason + ')';
  }
}

/**
 * Diagnostic only: reports whether the JIT ACL is currently granted. It never changes the
 * runtime mode; that is fixed at compile time by BuildConfig.NODE_MODE.
 */
export function probeJitAcl(): AclProbe {
  try {
    const info: bundleManager.BundleInfo = bundleManager.getBundleInfoForSelfSync(
      bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION);
    const tokenId: number = info.appInfo.accessTokenId;
    const manager: abilityAccessCtrl.AtManager = abilityAccessCtrl.createAtManager();
    const status: abilityAccessCtrl.GrantStatus =
      manager.checkAccessTokenSync(tokenId, ACL_WRITABLE_CODE_MEMORY as Permissions);
    const granted: boolean = status === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
    return new AclProbe(granted, ACL_WRITABLE_CODE_MEMORY + ' -> ' + status
      + (granted ? ' (PERMISSION_GRANTED)' : ' (not granted)'));
  } catch (e) {
    const detail: string = 'ACL probe failed: ' + JSON.stringify(e);
    Log.warn('NodeMode: ' + detail);
    return new AclProbe(false, detail);
  }
}

export function resolve(): NodeModeDecision {
  const probe: AclProbe = probeJitAcl();
  const built: string = BuildConfig.NODE_MODE === NODE_MODE_JIT ? NODE_MODE_JIT : NODE_MODE_COMPAT;
  const detail: string = 'BuildConfig.NODE_MODE=' + built + '; ' + probe.detail;
  return new NodeModeDecision(built, detail, probe);
}

let cached: NodeModeDecision | null = null;

export function decision(): NodeModeDecision {
  if (cached === null) {
    cached = resolve();
  }
  return cached;
}

/** Persist which runtime mode was used; useful on phones where third-party hilog is restricted. */
export function writeNodeModeEvidence(filesDir: string, result: NodeModeDecision, debugBuild: boolean): void {
  try {
    const dir: string = filesDir + '/payload';
    try {
      fs.mkdirSync(dir, true);
    } catch {
      // Already exists.
    }
    const record: Record<string, string | boolean> = {
      'schema': '1',
      'mode': result.mode,
      'reason': result.reason,
      'flags': result.flags(),
      'debugBuild': debugBuild,
      'deviceType': deviceInfo.deviceType,
      'deviceModel': deviceInfo.productModel,
      'osFullName': deviceInfo.osFullName,
      'aclGranted': result.acl.granted,
      'aclDetail': result.acl.detail,
      'writtenAt': new Date().toISOString(),
    };
    const payload: string = JSON.stringify(record, null, 2) + '\n';
    const file: string = dir + '/' + Names.NODE_MODE_FILE;
    const fh = fs.openSync(file, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
    try {
      fs.writeSync(fh.fd, payload);
    } finally {
      fs.closeSync(fh);
    }
    Log.info('node-mode evidence written: ' + file + ' (mode=' + result.mode + ')');
  } catch (e) {
    Log.warn('node-mode evidence write failed (non-fatal): ' + JSON.stringify(e));
  }
}
