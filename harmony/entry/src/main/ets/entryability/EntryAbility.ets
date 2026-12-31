import { AbilityConstant, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { WebBack } from '../app/WebBack';
import { Log } from '../common/Log';
import { decision as nodeModeDecision, NodeModeDecision } from '../common/NodeMode';

/**
 * Main ability of DeepSeek Harness HarmonyOS.
 *
 * Order matters on real devices:
 *   1. load the ArkUI page first (so the loading screen is visible),
 *   2. start the in-process Node runtime from the page, so stage text is on screen.
 *
 * `launchType: "singleton"` guarantees one owner for the loopback port and the DSH home directory.
 */
export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    void want;
    void launchParam;
    try {
      this.context.getApplicationContext().setColorMode(ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET);
    } catch (error) {
      Log.warn('setColorMode failed: ' + JSON.stringify(error));
    }

    const decision: NodeModeDecision = nodeModeDecision();
    const flags: string = decision.flags();
    AppStorage.setOrCreate<string>('nodeFlags', flags);
    AppStorage.setOrCreate<string>('nodeMode', decision.mode);
    Log.info('onCreate ' + decision.describe() + ' flags=' + flags
      + ' debug=' + this.context.applicationInfo.debug + ' filesDir=' + this.context.filesDir);
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        Log.error('loadContent failed: ' + JSON.stringify(err));
        return;
      }
      Log.info('loadContent ok; the page will start the Node runtime');
    });
  }

  /**
   * System back / back gesture: walk back inside ArkWeb first, and only leave the app when
   * there is no in-app history left. Returning true consumes the event.
   */
  onBackPressed(): boolean {
    return WebBack.consume();
  }

  onForeground(): void {
    Log.info('onForeground');
  }

  onBackground(): void {
    Log.warn('onBackground: the in-process Node runtime stays with the process; HarmonyOS may freeze or reclaim it');
  }

  onPrepareToTerminate(): boolean {
    Log.warn('onPrepareToTerminate: in-process Node has no graceful shutdown path and exits with the app');
    return false;
  }
}
