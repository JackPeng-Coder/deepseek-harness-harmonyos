import { BuildConfig } from './BuildConfig';

/** File and directory names shared by the ArkTS shell and the Node payload. */
export class Names {
  static readonly PAYLOAD_DIR: string = 'dsh';
  static readonly ENTRY_FILE: string = 'dsh-server.js';
  static readonly BOOTSTRAP_FILE: string = 'bootstrap.js';
  static readonly READY_FILE: string = 'server.ready.json';
  static readonly LOG_DIR: string = 'logs';
  static readonly SERVER_LOG: string = 'server.log';
  static readonly WORKSPACE_DIR: string = 'workspace';
  static readonly DSH_HOME_DIR: string = 'dsh';
  static readonly MAILBOX_DIR: string = 'host-mailbox';
  static readonly NODE_MODE_FILE: string = 'node-mode.json';
}

/** Environment variables mirrored in `harmony/payload/lib/env.js`. */
export class EnvNames {
  static readonly HOME: string = 'HOME';
  static readonly USERPROFILE: string = 'USERPROFILE';
  static readonly DSH_HOME: string = 'DSH_HOME';
  static readonly TMPDIR: string = 'TMPDIR';
  static readonly TMP: string = 'TMP';
  static readonly TEMP: string = 'TEMP';
  static readonly XDG_DATA_HOME: string = 'XDG_DATA_HOME';
  static readonly XDG_CACHE_HOME: string = 'XDG_CACHE_HOME';
  static readonly XDG_CONFIG_HOME: string = 'XDG_CONFIG_HOME';
  static readonly XDG_STATE_HOME: string = 'XDG_STATE_HOME';
  static readonly NO_PROXY: string = 'NO_PROXY';
  static readonly NO_PROXY_LOWER: string = 'no_proxy';
  static readonly PATH: string = 'PATH';
  static readonly DSH_WRAPPER_READY_FILE: string = 'DSH_WRAPPER_READY_FILE';
  static readonly DSH_WRAPPER_SERVER_LOG: string = 'DSH_WRAPPER_SERVER_LOG';
  static readonly DSH_WRAPPER_HOST: string = 'DSH_WRAPPER_HOST';
  static readonly DSH_WRAPPER_VERSION: string = 'DSH_WRAPPER_VERSION';
  static readonly DSH_PERMISSION_MODE: string = 'DSH_PERMISSION_MODE';
  static readonly ARK_HOST_MAILBOX: string = 'ARK_HOST_MAILBOX';
}

/** Launch stages shown on the in-app loading screen. */
export class Stage {
  static readonly IDLE: string = '准备启动';
  static readonly PREPARE: string = '准备应用沙箱';
  static readonly PAYLOAD: string = '检查运行时载荷';
  static readonly STARTING: string = '启动内置 Node 运行时';
  static readonly WAITING: string = '等待本地服务就绪';
  static readonly LOADING: string = '加载界面';
  static readonly READY: string = '已就绪';
  static readonly FAILED: string = '启动失败';

  static step(stage: string): number {
    if (stage === Stage.PREPARE) return 1;
    if (stage === Stage.PAYLOAD) return 2;
    if (stage === Stage.STARTING) return 3;
    if (stage === Stage.WAITING) return 4;
    if (stage === Stage.LOADING) return 5;
    if (stage === Stage.READY) return 5;
    return 0;
  }
}

export class Timing {
  /** First launch creates the DSH profile and SQLite/search indexes; allow plenty of time. */
  static readonly READY_TIMEOUT_MS: number = 180000;
  static readonly READY_INTERVAL_MS: number = 400;
  static readonly PAGE_WATCHDOG_MS: number = 45000;
}

export class AppInfo {
  static readonly NAME: string = BuildConfig.APP_NAME;
  static readonly VERSION: string = BuildConfig.APP_VERSION;
}
