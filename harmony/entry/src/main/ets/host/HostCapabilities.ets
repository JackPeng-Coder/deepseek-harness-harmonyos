import { abilityAccessCtrl, bundleManager, common, Permissions, Want } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { NodeRuntime } from '@fellow99/node-bridge';
import { Log } from '../common/Log';
import { Ports } from '../common/Ports';

/**
 * ArkTS side of the Node -> ArkTS host capability bridge (served through the file mailbox).
 *
 * The capability names are a fixed set of eight. Anything not implemented yet answers
 * `not-implemented` truthfully instead of pretending to succeed.
 */
export class HostCapabilities {
  static readonly NAMES: string[] = [
    'runtime.facts',
    'perm.check',
    'perm.request',
    'perm.openAppInfo',
    'fs.pickFiles',
    'fs.pickFolder',
    'shell.openExternal',
    'notify.show'
  ];

  /** A permission dialog on some devices never resolves; cap the wait so the serial mailbox pump cannot hang. */
  static readonly REQUEST_TIMEOUT_MS: number = 10000;

  private static withTimeout<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
    let handle: number = -1;
    const guard: Promise<undefined> = new Promise<undefined>((resolve: (value: undefined) => void) => {
      handle = setTimeout(() => {
        resolve(undefined);
      }, ms);
    });
    const clear = (): void => {
      if (handle !== -1) {
        clearTimeout(handle);
        handle = -1;
      }
    };
    return Promise.race([work as Promise<T | undefined>, guard]).finally(clear);
  }

  private static notImplemented(name: string): string {
    return JSON.stringify({
      ok: false,
      error: 'not-implemented',
      detail: name + ' is not available on this HarmonyOS build yet'
    });
  }

  private static ok(payload: string): string {
    return '{"ok":true,"result":' + payload + '}';
  }

  private static fail(code: string, detail: string): string {
    return JSON.stringify({ ok: false, error: code, detail: detail });
  }

  static install(runtime: NodeRuntime, context: common.UIAbilityContext): string {
    const host = runtime.host;
    let implemented: number = 0;

    host.register('runtime.facts', (argsJson: string): string => {
      void argsJson;
      return HostCapabilities.ok('{"platform":"openharmony","mode":"in-process","filesDir":'
        + JSON.stringify(context.filesDir) + '}');
    });
    implemented++;

    host.register('shell.openExternal', async (argsJson: string): Promise<string> => {
      const url: string = Ports.stringAfterKey(argsJson, 'url');
      if (url.length === 0) {
        Log.warn('shell.openExternal rejected: missing url');
        return HostCapabilities.fail('bad-args', 'missing url');
      }
      if (!url.startsWith('http://') && !url.startsWith('https://')) {
        Log.warn('shell.openExternal rejected non-http(s) url: ' + url);
        return HostCapabilities.fail('scheme-rejected', 'only http/https is allowed');
      }
      const want: Want = { action: 'ohos.want.action.viewData', uri: url };
      try {
        await context.startAbility(want);
        return HostCapabilities.ok('{"opened":true}');
      } catch (error) {
        Log.warn('openExternal failed: ' + JSON.stringify(error));
        return HostCapabilities.fail('start-ability-failed', String(error));
      }
    });
    implemented++;

    host.register('perm.check', (argsJson: string): string => {
      return HostCapabilities.permCheck(argsJson);
    });
    implemented++;

    host.register('perm.request', (argsJson: string): Promise<string> => {
      return HostCapabilities.permRequest(context, argsJson);
    });
    implemented++;

    host.register('perm.openAppInfo', (argsJson: string): Promise<string> => {
      void argsJson;
      return HostCapabilities.openAppInfo(context);
    });
    implemented++;

    // These remain honestly unimplemented: a document-picker URI cannot be used as a plain
    // filesystem path by the in-process Node runtime without a file-descriptor bridge.
    const deferred: string[] = ['fs.pickFiles', 'fs.pickFolder', 'notify.show'];
    for (const name of deferred) {
      host.register(name, (argsJson: string): string => {
        void argsJson;
        return HostCapabilities.notImplemented(name);
      });
      implemented++;
    }

    const summary: string = 'host capabilities registered: ' + implemented
      + ' (implemented: runtime.facts / shell.openExternal / perm.check / perm.request / perm.openAppInfo)';
    Log.info(summary);
    return summary;
  }

  private static permCheck(argsJson: string): string {
    const permission: string = Ports.stringAfterKey(argsJson, 'name');
    if (permission.length === 0) {
      return HostCapabilities.fail('bad-args', 'missing name');
    }
    let granted: boolean = false;
    let detail: string = '';
    try {
      const info: bundleManager.BundleInfo = bundleManager.getBundleInfoForSelfSync(
        bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION);
      const tokenId: number = info.appInfo.accessTokenId;
      const manager: abilityAccessCtrl.AtManager = abilityAccessCtrl.createAtManager();
      const status: abilityAccessCtrl.GrantStatus = manager.checkAccessTokenSync(
        tokenId, permission as Permissions);
      granted = status === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
      detail = 'checkAccessTokenSync returned ' + status + (granted ? ' (PERMISSION_GRANTED)' : ' (not granted)');
    } catch (e) {
      detail = 'permission check failed: ' + JSON.stringify(e);
      Log.error('perm.check failed: ' + detail);
    }
    return '{"ok":true,"capability":"perm.check","permission":' + JSON.stringify(permission)
      + ',"granted":' + (granted ? 'true' : 'false')
      + ',"detail":' + JSON.stringify(detail)
      + ',"hint":' + JSON.stringify('Some devices report false negatives; the real read/write result is authoritative.')
      + '}';
  }

  private static permissionList(argsJson: string): string[] {
    const out: string[] = [];
    if (argsJson.length === 0) {
      return out;
    }
    const keyAt: number = argsJson.indexOf('"permissions"');
    if (keyAt < 0) {
      return out;
    }
    let i: number = argsJson.indexOf('[', keyAt);
    if (i < 0) {
      return out;
    }
    i++;
    while (i < argsJson.length) {
      const ch: string = argsJson.charAt(i);
      if (ch === ']') {
        break;
      }
      if (ch !== '"') {
        i++;
        continue;
      }
      let j: number = i + 1;
      let text: string = '';
      while (j < argsJson.length) {
        const c: string = argsJson.charAt(j);
        if (c === '\\' && j + 1 < argsJson.length) {
          const next: string = argsJson.charAt(j + 1);
          if (next === '"' || next === '\\') {
            text += next;
            j += 2;
            continue;
          }
          text += c;
          j++;
          continue;
        }
        if (c === '"') {
          break;
        }
        text += c;
        j++;
      }
      if (text.length > 0) {
        out.push(text);
      }
      i = j + 1;
    }
    return out;
  }

  private static async permRequest(context: common.UIAbilityContext, argsJson: string): Promise<string> {
    const list: string[] = HostCapabilities.permissionList(argsJson);
    if (list.length === 0) {
      const single: string = Ports.stringAfterKey(argsJson, 'name');
      if (single.length > 0) {
        list.push(single);
      }
    }
    if (list.length === 0) {
      return HostCapabilities.fail('bad-args', 'permissions array or name is required');
    }
    const typed: Permissions[] = [];
    for (const p of list) {
      typed.push(p as Permissions);
    }
    try {
      const manager: abilityAccessCtrl.AtManager = abilityAccessCtrl.createAtManager();
      const result = await HostCapabilities.withTimeout(
        manager.requestPermissionsFromUser(context, typed), HostCapabilities.REQUEST_TIMEOUT_MS);
      if (result === undefined) {
        Log.warn('perm.request timed out after ' + HostCapabilities.REQUEST_TIMEOUT_MS + ' ms');
        return JSON.stringify({
          ok: true,
          capability: 'perm.request',
          requested: list.length,
          granted: 0,
          denied: 0,
          timeout: true,
          results: []
        });
      }
      let grantedCount: number = 0;
      let deniedCount: number = 0;
      const rows: string[] = [];
      for (let i = 0; i < result.permissions.length; i++) {
        const code: number = i < result.authResults.length ? result.authResults[i] : -1;
        const okItem: boolean = code === 0;
        if (okItem) {
          grantedCount = grantedCount + 1;
        } else {
          deniedCount = deniedCount + 1;
        }
        rows.push(JSON.stringify({ permission: result.permissions[i], authResult: code, granted: okItem }));
      }
      Log.info('perm.request: requested ' + list.length + ', granted ' + grantedCount + ', denied ' + deniedCount);
      const parsed: Object = JSON.parse('[' + rows.join(',') + ']');
      return JSON.stringify({
        ok: true,
        capability: 'perm.request',
        requested: list.length,
        granted: grantedCount,
        denied: deniedCount,
        results: parsed
      });
    } catch (e) {
      const err = e as BusinessError;
      const code: number = typeof err.code === 'number' ? err.code : -1;
      const message: string = typeof err.message === 'string' ? err.message : String(e);
      Log.error('perm.request failed: ' + code + ' | ' + message);
      return HostCapabilities.fail('request-failed', code + ' | ' + message);
    }
  }

  private static async openAppInfo(context: common.UIAbilityContext): Promise<string> {
    let self: string = '';
    try {
      const info: bundleManager.BundleInfo = bundleManager.getBundleInfoForSelfSync(
        bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      self = info.name;
    } catch (e) {
      return HostCapabilities.fail('bundle-info-unavailable', String(e));
    }
    if (self.length === 0) {
      return HostCapabilities.fail('bundle-info-unavailable', 'bundle name is empty');
    }
    const params: Record<string, Object> = { 'bundleName': self, 'pushParams': self };
    const want: Want = {
      bundleName: 'com.huawei.hmos.settings',
      abilityName: 'com.huawei.hmos.settings.MainAbility',
      action: 'ohos.settings.application.details',
      parameters: params
    };
    try {
      await context.startAbility(want);
      return JSON.stringify({ ok: true, capability: 'perm.openAppInfo', bundleName: self, target: 'system-settings' });
    } catch (e) {
      Log.warn('perm.openAppInfo failed: ' + String(e));
      return HostCapabilities.fail('deep-link-failed',
        String(e) + '; open Settings > Apps > DeepSeek Harness > Permissions manually');
    }
  }
}
