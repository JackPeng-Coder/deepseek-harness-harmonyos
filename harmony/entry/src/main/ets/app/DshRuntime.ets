import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { NodeLogEntry, NodeRuntime, NodeRuntimeOptions } from '@fellow99/node-bridge';
import { BuildConfig } from '../common/BuildConfig';
import { EnvNames, Names, Stage, Timing } from '../common/Constants';
import { Log } from '../common/Log';
import { decision as nodeModeDecision, writeNodeModeEvidence } from '../common/NodeMode';
import { Ports, ReadyInfo } from '../common/Ports';
import { HostCapabilities } from '../host/HostCapabilities';
import { Payload, PayloadPlan, PayloadRoute } from './Payload';

export class LaunchResult {
  ok: boolean = false;
  url: string = '';
  message: string = '';
}

/**
 * Launches the standalone DeepSeek Harness stack inside the app process:
 *
 *   1. prepare   - sandbox directories (HOME, DSH_HOME, workspace, logs, tmp)
 *   2. payload   - upstream runtime + Web UI + HarmonyOS overlay inside resfile/dsh
 *   3. runtime   - NodeRuntime.start (in-process libnode.so, loopback only)
 *   4. ready     - wait for the marker written by dsh-server.js, fail fast on FATAL
 *   5. load      - hand the authenticated loopback URL to ArkWeb
 *
 * `node::Start` can only run once per process, so launch() is idempotent and failures require
 * restarting the app.
 */
export class DshRuntime {
  private static instance: DshRuntime | null = null;
  private runtime: NodeRuntime = NodeRuntime.getInstance();
  private launched: boolean = false;
  private startedAt: number = 0;
  private attempts: number = 0;
  private lastCrashText: string = '';
  private lastStage: string = '';

  static get(): DshRuntime {
    if (DshRuntime.instance === null) {
      DshRuntime.instance = new DshRuntime();
    }
    return DshRuntime.instance;
  }

  private static wait(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        resolve();
      }, ms);
    });
  }

  private buildEnv(context: common.UIAbilityContext, plan: PayloadPlan, readyPath: string,
    serverLog: string): Record<string, string> {
    const env: Record<string, string> = {};
    env[EnvNames.HOME] = context.filesDir;
    env[EnvNames.USERPROFILE] = context.filesDir;
    env[EnvNames.DSH_HOME] = context.filesDir + '/' + Names.DSH_HOME_DIR;
    env[EnvNames.TMPDIR] = context.filesDir + '/tmp';
    env[EnvNames.TMP] = context.filesDir + '/tmp';
    env[EnvNames.TEMP] = context.filesDir + '/tmp';
    env[EnvNames.XDG_DATA_HOME] = context.filesDir + '/data';
    env[EnvNames.XDG_CACHE_HOME] = context.filesDir + '/cache';
    env[EnvNames.XDG_CONFIG_HOME] = context.filesDir + '/config';
    env[EnvNames.XDG_STATE_HOME] = context.filesDir + '/state';
    env[EnvNames.NO_PROXY] = '127.0.0.1,localhost,::1';
    env[EnvNames.NO_PROXY_LOWER] = '127.0.0.1,localhost,::1';
    env[EnvNames.PATH] = '/system/bin:' + context.filesDir + '/bin';
    env[EnvNames.DSH_WRAPPER_READY_FILE] = readyPath;
    env[EnvNames.DSH_WRAPPER_SERVER_LOG] = serverLog;
    env[EnvNames.DSH_WRAPPER_HOST] = '127.0.0.1';
    env[EnvNames.DSH_WRAPPER_VERSION] = BuildConfig.APP_VERSION;
    // bwrap/Landlock cannot run in the app sandbox; HarmonyOS itself confines the process.
    env[EnvNames.DSH_PERMISSION_MODE] = 'danger-full-access';
    env[EnvNames.ARK_HOST_MAILBOX] = context.filesDir + '/' + Names.MAILBOX_DIR;
    return env;
  }

  /** Collect log lines from the current launch only. */
  private logsSince(count: number): string {
    const entries: NodeLogEntry[] = this.runtime.logs(count);
    let text: string = '';
    for (const entry of entries) {
      if (entry.at === 0 || entry.at >= this.startedAt) {
        text += entry.text + '\n';
      }
    }
    return text;
  }

  async launch(context: common.UIAbilityContext, onStage: (stage: string) => void): Promise<LaunchResult> {
    const result: LaunchResult = new LaunchResult();
    if (this.launched) {
      result.message = 'The in-process Node runtime has already been started in this process. Restart the app to try again.';
      return result;
    }
    this.startedAt = Date.now();
    this.launched = true;

    // 1/5 Sandbox directories.
    onStage(Stage.PREPARE);
    this.lastStage = Stage.PREPARE;
    this.ensureDir(context.filesDir + '/payload');
    this.ensureDir(context.filesDir + '/' + Names.LOG_DIR);
    this.ensureDir(context.filesDir + '/' + Names.WORKSPACE_DIR);
    this.ensureDir(context.filesDir + '/' + Names.DSH_HOME_DIR);
    this.ensureDir(context.filesDir + '/tmp');
    this.ensureDir(context.filesDir + '/' + Names.MAILBOX_DIR);

    // 2/5 Payload.
    onStage(Stage.PAYLOAD);
    this.lastStage = Stage.PAYLOAD;
    const plan: PayloadPlan = Payload.plan(context);
    if (plan.route !== PayloadRoute.READONLY) {
      result.message = plan.decision;
      Log.error('launch failed (payload): ' + plan.decision);
      return result;
    }

    const readyPath: string = context.filesDir + '/payload/' + Names.READY_FILE;
    const serverLog: string = context.filesDir + '/' + Names.LOG_DIR + '/' + Names.SERVER_LOG;
    this.removeIfExists(readyPath);

    // 3/5 Start the in-process Node runtime.
    onStage(Stage.STARTING);
    this.lastStage = Stage.STARTING;
    const modeDecision = nodeModeDecision();
    writeNodeModeEvidence(context.filesDir, modeDecision, context.applicationInfo.debug);
    const options: NodeRuntimeOptions = {
      scriptPath: plan.scriptPath,
      entry: plan.entry,
      readonlyRoot: plan.readonlyRoot,
      payloadRoot: context.filesDir + '/payload',
      cwd: context.filesDir + '/' + Names.WORKSPACE_DIR,
      logPath: context.filesDir + '/payload/node.log',
      env: this.buildEnv(context, plan, readyPath, serverLog),
      flags: AppStorage.get<string>('nodeFlags') ?? modeDecision.flags(),
    };
    const started = this.runtime.start(context, options);
    Log.info('NodeRuntime.start -> ok=' + started.ok + ' code=' + started.code + ' state=' + started.state
      + '; ' + started.message);
    if (!started.ok) {
      result.message = 'Runtime start failed (code=' + started.code + '): ' + started.message;
      this.runtime.markFailed(result.message);
      return result;
    }

    // Host capability mailbox used by optional host helpers and external links.
    const mailboxDir: string = context.filesDir + '/' + Names.MAILBOX_DIR;
    const mailboxState: string = this.runtime.host.startMailbox(mailboxDir, 100);
    const caps: string = HostCapabilities.install(this.runtime, context);
    Log.info(caps + ' | mailbox=' + mailboxState);

    // 4/5 Wait for the loopback server marker.
    onStage(Stage.WAITING);
    this.lastStage = Stage.WAITING;
    const deadline: number = Date.now() + Timing.READY_TIMEOUT_MS;
    let ready: ReadyInfo = new ReadyInfo();
    let channel: string = 'none';
    let fatal: string = '';
    while (Date.now() < deadline) {
      this.attempts++;
      ready = Ports.readMarker(readyPath);
      if (ready.ok() && ready.startedAt >= this.startedAt) {
        channel = 'marker';
        break;
      }
      const logs: string = this.logsSince(120);
      fatal = Ports.parseFatal(logs);
      if (fatal.length > 0) {
        break;
      }
      const fromLog: ReadyInfo = Ports.parseReadyLog(logs);
      if (fromLog.ok()) {
        // Fallback only when the marker is missing: the log line intentionally carries no token.
        ready = fromLog;
        channel = 'log';
        break;
      }
      if (this.attempts % 15 === 0) {
        Log.info('waiting for DSH server, attempt ' + this.attempts + ' (marker=' + readyPath + ')');
      }
      await DshRuntime.wait(Timing.READY_INTERVAL_MS);
    }

    if (fatal.length > 0) {
      this.runtime.markFailed('server fatal: ' + fatal);
      result.message = 'The local DeepSeek Harness server reported a fatal error: ' + fatal + ' (details in ' + serverLog + ')';
      Log.error(result.message);
      return result;
    }

    if (!ready.ok()) {
      const crash = this.runtime.lastCrash();
      this.lastCrashText = crash === null
        ? 'no crash record'
        : 'crash=' + (crash.signal ?? 'unknown') + ' stage=' + crash.stage;
      const tail: string = this.logsSince(160).slice(-1600);
      result.message = 'Timed out waiting for the local server (' + Timing.READY_TIMEOUT_MS + ' ms, '
        + this.attempts + ' attempts); marker=' + readyPath + '; ' + this.lastCrashText + '; log tail=' + tail;
      this.runtime.markFailed(result.message);
      Log.error(result.message);
      return result;
    }

    // 5/5 Hand the authenticated URL to ArkWeb.
    onStage(Stage.LOADING);
    this.runtime.markRunning();
    result.ok = true;
    result.url = ready.entryUrl();
    Log.info('server ready (channel=' + channel + '): ' + ready.origin() + ' (version=' + ready.version
      + ', startedAt=' + ready.startedAt + ', token=' + (ready.urlWithToken.length > 0 ? 'present' : 'absent') + ')');
    return result;
  }

  /** A short diagnostic summary for the error screen, without secrets. */
  diagnostics(): string {
    const crash = this.runtime.lastCrash();
    const crashText: string = crash === null
      ? this.lastCrashText
      : 'signal=' + (crash.signal ?? 'unknown') + ', stage=' + crash.stage + ', hint=' + (crash.hint ?? 'none');
    return 'stage=' + this.lastStage + '; ' + crashText;
  }

  private ensureDir(dir: string): void {
    try {
      if (fs.accessSync(dir)) {
        return;
      }
      fs.mkdirSync(dir, true);
    } catch (error) {
      Log.warn('ensureDir failed (continuing): ' + dir + ' ' + JSON.stringify(error));
    }
  }

  private removeIfExists(path: string): void {
    try {
      if (fs.accessSync(path)) {
        fs.unlinkSync(path);
        Log.info('stale ready marker removed: ' + path);
      }
    } catch (error) {
      Log.warn('remove stale ready marker failed (continuing): ' + JSON.stringify(error));
    }
  }
}
