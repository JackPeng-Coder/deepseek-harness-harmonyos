import { hilog } from '@kit.PerformanceAnalysisKit';

const LOG_DOMAIN: number = 0x0c01;
const LOG_TAG: string = 'DeepSeekHarnessOS';

/** Thin hilog wrapper with a stable prefix for filtering with `hdc hilog | grep DeepSeekHarnessOS`. */
export class Log {
  static info(message: string): void {
    hilog.info(LOG_DOMAIN, LOG_TAG, '[harmony] %{public}s', message);
  }

  static warn(message: string): void {
    hilog.warn(LOG_DOMAIN, LOG_TAG, '[harmony] %{public}s', message);
  }

  static error(message: string): void {
    hilog.error(LOG_DOMAIN, LOG_TAG, '[harmony] %{public}s', message);
  }
}
