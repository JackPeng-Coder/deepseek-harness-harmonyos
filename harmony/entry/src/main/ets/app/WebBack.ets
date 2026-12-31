/**
 * Bridge between the Ability's system back gesture and the ArkWeb history stack.
 *
 * On phones the system back gesture must first walk back inside the single-page app before it
 * leaves DeepSeek Harness. The page registers its WebviewController-backed handler here.
 */
export type BackHandler = () => boolean;

export class WebBack {
  private static handler: BackHandler | null = null;

  static set(handler: BackHandler): void {
    WebBack.handler = handler;
  }

  static clear(): void {
    WebBack.handler = null;
  }

  /** Returns true when the back event was consumed by the WebView. */
  static consume(): boolean {
    if (WebBack.handler === null) {
      return false;
    }
    return WebBack.handler();
  }
}
