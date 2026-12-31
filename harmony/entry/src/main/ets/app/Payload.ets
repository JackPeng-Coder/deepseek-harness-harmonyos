import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { Names } from '../common/Constants';
import { Log } from '../common/Log';

export enum PayloadRoute {
  READONLY = 'readonly',
  ARCHIVE = 'archive',
  MISSING = 'missing'
}

/** Result of probing the read-only payload packaged in the HAP `resfile/dsh` directory. */
export class PayloadPlan {
  route: PayloadRoute = PayloadRoute.MISSING;
  readonlyRoot: string = '';
  entry: string = '';
  scriptPath: string = '';
  productPath: string = '';
  decision: string = '';
}

export class Payload {
  private static exists(path: string): boolean {
    try {
      return fs.accessSync(path);
    } catch (error) {
      return false;
    }
  }

  /**
   * The upstream runtime (`@deepseek-ai/dsh` + built Web frontend) and the Node host scripts are
   * both required. Probing the host script alone is not enough, so a missing payload is reported
   * before the in-process Node runtime starts.
   */
  static plan(context: common.UIAbilityContext): PayloadPlan {
    const plan: PayloadPlan = new PayloadPlan();
    const readonlyRoot: string = context.resourceDir + '/' + Names.PAYLOAD_DIR;
    plan.readonlyRoot = readonlyRoot;

    const productAbs: string = readonlyRoot + '/node_modules/@deepseek-ai/dsh/lib/bin.js';
    const uiAbs: string = readonlyRoot + '/node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html';
    const overlayAbs: string = readonlyRoot + '/harmony.patch.yml';
    const bootstrapAbs: string = readonlyRoot + '/' + Names.BOOTSTRAP_FILE;
    const hostAbs: string = readonlyRoot + '/' + Names.ENTRY_FILE;
    const jitlessAbs: string = readonlyRoot + '/jitless/index.js';
    plan.productPath = productAbs;

    const hasProduct: boolean = Payload.exists(productAbs) && Payload.exists(uiAbs)
      && Payload.exists(overlayAbs) && Payload.exists(jitlessAbs);
    const hasHost: boolean = Payload.exists(hostAbs) && Payload.exists(bootstrapAbs);

    if (hasProduct && hasHost) {
      plan.route = PayloadRoute.READONLY;
      plan.entry = Names.ENTRY_FILE;
      plan.scriptPath = bootstrapAbs;
      plan.decision = 'resfile payload ready: ' + productAbs + ' + Web dist + host scripts; bootstrap=' + bootstrapAbs;
      Log.info('payload route=' + plan.route + '; ' + plan.decision);
      return plan;
    }

    plan.route = PayloadRoute.MISSING;
    plan.decision = 'payload missing: expected ' + productAbs + ', ' + uiAbs + ', ' + overlayAbs + ', '
      + jitlessAbs + ' and host scripts ' + hostAbs + ' / ' + bootstrapAbs
      + '. Run `node harmony/scripts/collect-dsh.mjs --apply` and rebuild the HAP.';
    Log.error(plan.decision);
    return plan;
  }
}
