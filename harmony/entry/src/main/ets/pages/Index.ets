import { common, Want } from '@kit.AbilityKit';
import { picker } from '@kit.CoreFileKit';
import { KeyboardAvoidMode } from '@kit.ArkUI';
import { webview } from '@kit.ArkWeb';
import { DshRuntime, LaunchResult } from '../app/DshRuntime';
import { BackHandler, WebBack } from '../app/WebBack';
import { Stage, Timing } from '../common/Constants';
import { Log } from '../common/Log';

/**
 * Main screen.
 *
 * While the in-process Node server boots, the page shows a branded loading screen with the
 * current stage. Once the loopback server is ready, ArkWeb loads the official DeepSeek Harness
 * Web UI from 127.0.0.1 with the one-time launch token; the server exchanges the token for an
 * HttpOnly cookie and redirects to `./`, so the token leaves the address bar immediately.
 * Errors are shown in-app (never a blank page), and the WebView is only created after a URL exists.
 */
@Entry
@Component
struct Index {
  @StorageProp('nodeMode') @Watch('onNodeModeChange') nodeMode: string = 'unknown';
  @State stage: string = Stage.IDLE;
  @State step: number = 0;
  @State detail: string = '正在准备应用沙箱';
  @State url: string = '';
  @State failed: boolean = false;
  @State errorText: string = '';
  @State diagnostics: string = '';
  @State pageLoaded: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();
  private launched: boolean = false;
  private watchdog: number = -1;
  private backHandler: BackHandler = (): boolean => {
    return this.handleBack();
  };

  aboutToAppear(): void {
    WebBack.set(this.backHandler);
    try {
      // Resize the WebView instead of panning it when the soft keyboard opens, so the composer
      // (at the bottom of the page) always stays above the keyboard on phones.
      this.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE);
    } catch (error) {
      Log.warn('setKeyboardAvoidMode failed: ' + JSON.stringify(error));
    }
    this.start();
  }

  aboutToDisappear(): void {
    WebBack.clear();
    this.clearWatchdog();
  }

  private modeLine(): string {
    if (this.nodeMode === 'compat') {
      return '兼容模式 · 无需 JIT 权限';
    }
    if (this.nodeMode === 'jit') {
      return 'JIT 模式';
    }
    return '正在检测运行模式…';
  }

  private onNodeModeChange(): void {
    if (!this.failed && this.url.length === 0) {
      this.detail = this.modeLine();
    }
  }

  private abilityContext(): common.UIAbilityContext {
    const host: common.Context | undefined = this.getUIContext().getHostContext();
    if (host === undefined) {
      throw new Error('UIAbilityContext is unavailable; the page was not hosted by an Ability');
    }
    return host as common.UIAbilityContext;
  }

  private clearWatchdog(): void {
    if (this.watchdog >= 0) {
      clearTimeout(this.watchdog);
      this.watchdog = -1;
    }
  }

  private fail(reason: string): void {
    if (this.failed) {
      return;
    }
    this.clearWatchdog();
    this.failed = true;
    this.stage = Stage.FAILED;
    this.step = 0;
    this.errorText = reason;
    this.diagnostics = DshRuntime.get().diagnostics();
    Log.error('UI failure: ' + reason);
  }

  private start(): void {
    if (this.launched) {
      return;
    }
    this.launched = true;
    let context: common.UIAbilityContext;
    try {
      context = this.abilityContext();
    } catch (error) {
      this.fail('无法获取 UIAbilityContext：' + JSON.stringify(error));
      return;
    }
    DshRuntime.get().launch(context, (stage: string) => {
      this.stage = stage;
      this.step = Stage.step(stage);
      this.detail = stage === Stage.LOADING ? '正在加载 DeepSeek Harness 界面…' : this.modeLine();
      Log.info('stage: ' + stage);
    }).then((result: LaunchResult) => {
      if (!result.ok) {
        this.fail(result.message);
        return;
      }
      this.url = result.url;
      this.stage = Stage.READY;
      this.step = 5;
      this.detail = '正在加载 DeepSeek Harness 界面…';
      // Some ArkWeb failures never reach onPageEnd; fail visibly instead of spinning forever.
      this.watchdog = setTimeout(() => {
        if (!this.pageLoaded) {
          this.fail('界面在 ' + Timing.PAGE_WATCHDOG_MS + ' ms 内未加载完成，可能是 ArkWeb 无法访问本机回环地址。');
        }
      }, Timing.PAGE_WATCHDOG_MS);
    }).catch((error: Object) => {
      this.fail('启动过程异常：' + JSON.stringify(error));
    });
  }

  /** Origin of the local DSH server, without the query string. */
  private localOrigin(): string {
    if (this.url.length === 0) {
      return '';
    }
    const cut: number = this.url.indexOf('?');
    return cut > 0 ? this.url.substring(0, cut) : this.url;
  }

  private isLocalServiceUrl(loaded: string): boolean {
    const origin: string = this.localOrigin();
    if (origin.length === 0 || loaded.length === 0) {
      return false;
    }
    return loaded === origin || loaded.startsWith(origin + '/') || loaded.startsWith(origin + '?')
      || loaded.startsWith(origin + '#');
  }

  private openExternal(url: string): void {
    try {
      const context: common.UIAbilityContext = this.abilityContext();
      const want: Want = { action: 'ohos.want.action.viewData', uri: url };
      context.startAbility(want).catch((error: Object) => {
        Log.warn('openExternal failed: ' + JSON.stringify(error));
      });
    } catch (error) {
      Log.warn('openExternal unavailable: ' + JSON.stringify(error));
    }
  }

  /**
   * Keep the WebView on the local DSH origin. Main-frame http(s) navigations to other sites
   * open in the system browser instead of trapping the user in a page without a back button;
   * internal schemes (about:, blob:, data:) stay in the WebView.
   */
  private handleOverrideUrl(request: WebResourceRequest): boolean {
    const url: string = request.getRequestUrl();
    if (!request.isMainFrame()) {
      return false;
    }
    if (url.length === 0 || url.startsWith('about:') || url.startsWith('blob:') || url.startsWith('data:')) {
      return false;
    }
    if (this.isLocalServiceUrl(url)) {
      return false;
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
      this.openExternal(url);
      return true;
    }
    return false;
  }

  /** Phone attachment picker: bridge the WebView's <input type=file> to the system document picker. */
  private async pickFiles(event: OnShowFileSelectorEvent): Promise<void> {
    try {
      const context: common.UIAbilityContext = this.abilityContext();
      const documentPicker = new picker.DocumentViewPicker(context);
      const options = new picker.DocumentSelectOptions();
      const multiple: boolean = event.fileSelector.getMode() === FileSelectorMode.FileOpenMultipleMode;
      options.maxSelectNumber = multiple ? 10 : 1;
      const uris: Array<string> = await documentPicker.select(options);
      event.result.handleFileList(uris ?? []);
    } catch (error) {
      Log.warn('file picker cancelled or failed: ' + JSON.stringify(error));
      event.result.handleFileList([]);
    }
  }

  private onLoaded(loaded: string): void {
    this.pageLoaded = true;
    this.detail = '已加载';
    this.clearWatchdog();
    if (this.isLocalServiceUrl(loaded)) {
      // The launch token is exchanged for a cookie and redirected to `./`; log only the origin.
      Log.info('WebView loaded ' + this.localOrigin() + ' (token=' + (loaded.indexOf('token=') >= 0 ? 'in-url' : 'exchanged') + ')');
    }
  }

  /** Phone back gesture: step back in the SPA history before letting the system close the app. */
  private handleBack(): boolean {
    if (this.url.length === 0 || this.failed) {
      return false;
    }
    try {
      if (this.controller.accessBackward()) {
        this.controller.backward();
        return true;
      }
    } catch (error) {
      Log.warn('WebView back failed: ' + JSON.stringify(error));
    }
    return false;
  }

  @Builder
  brandHeader() {
    Column({ space: 10 }) {
      Image($r('app.media.startIcon'))
        .width(76)
        .height(76)
        .borderRadius(20)
        .objectFit(ImageFit.Cover)
      Text('DeepSeek Harness')
        .fontSize(28)
        .fontWeight(FontWeight.Bold)
        .fontColor('#0B0C0F')
      Text('HarmonyOS 独立版')
        .fontSize(14)
        .fontColor('#646A73')
    }
  }

  @Builder
  loadingView() {
    Column() {
      this.brandHeader()

      Column({ space: 12 }) {
        Progress({ value: this.step, total: 5, type: ProgressType.Linear })
          .width(220)
          .height(4)
          .color('#0B0C0F')
          .backgroundColor('#E6E8EB')
        Text(this.stage)
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor('#1F2329')
        Text(this.detail)
          .fontSize(12)
          .fontColor('#7A8089')
          .textAlign(TextAlign.Center)
          .width('82%')
      }
      .margin({ top: 40 })
      .width('100%')
      .alignItems(HorizontalAlign.Center)

      Row({ space: 8 }) {
        Text('●')
          .fontSize(9)
          .fontColor(this.nodeMode === 'compat' ? '#2E9E5B' : '#C98A12')
        Text(this.modeLine())
          .fontSize(12)
          .fontColor('#5C626B')
      }
      .padding({ left: 12, right: 12, top: 6, bottom: 6 })
      .backgroundColor('#F2F3F5')
      .borderRadius(14)
      .margin({ top: 26 })

      Blank()

      Text('首次启动会在应用沙箱内初始化 DeepSeek Harness 运行时，约需 5–20 秒')
        .fontSize(11)
        .fontColor('#9AA0A8')
        .textAlign(TextAlign.Center)
        .margin({ bottom: 8 })
      Text('内容由 AI 生成，请仔细甄别')
        .fontSize(11)
        .fontColor('#9AA0A8')
        .margin({ bottom: 10 })
    }
    .width('100%')
    .height('100%')
    .padding({ top: 88, left: 24, right: 24, bottom: 12 })
    .backgroundColor('#FFFFFF')
  }

  @Builder
  errorView() {
    Column() {
      this.brandHeader()

      Column({ space: 12 }) {
        Text('启动失败')
          .fontSize(18)
          .fontWeight(FontWeight.Bold)
          .fontColor('#B3261E')
        Text(this.errorText)
          .fontSize(13)
          .lineHeight(20)
          .fontColor('#3B4048')
          .width('100%')
          .textAlign(TextAlign.Start)
          .copyOption(CopyOptions.LocalDevice)
        if (this.diagnostics.length > 0) {
          Text(this.diagnostics)
            .fontSize(11)
            .fontColor('#8A9099')
            .width('100%')
            .copyOption(CopyOptions.LocalDevice)
        }
        Text('请从最近任务中彻底关闭应用后重新打开。如果仍然失败，可连接电脑执行 `hdc shell` 查看应用沙箱内的 logs/server.log 与 payload/node.log。')
          .fontSize(12)
          .lineHeight(19)
          .fontColor('#6B717A')
          .width('100%')
      }
      .width('100%')
      .padding(16)
      .margin({ top: 32 })
      .backgroundColor('#FAFAFB')
      .borderRadius(14)
      .border({ width: 1, color: '#ECEDEF' })

      Blank()

      Text('内容由 AI 生成，请仔细甄别')
        .fontSize(11)
        .fontColor('#9AA0A8')
        .margin({ bottom: 10 })
    }
    .width('100%')
    .height('100%')
    .padding({ top: 72, left: 22, right: 22, bottom: 12 })
    .backgroundColor('#FFFFFF')
  }

  build() {
    Stack() {
      if (this.url.length > 0 && !this.failed) {
        Web({ src: this.url, controller: this.controller })
          .domStorageAccess(true)
          .databaseAccess(true)
          .javaScriptAccess(true)
          .fileAccess(false)
          .darkMode(WebDarkMode.Auto)
          .metaViewport(true)
          .overviewModeAccess(false)
          .horizontalScrollBarAccess(false)
          .verticalScrollBarAccess(false)
          .width('100%')
          .height('100%')
          .onPageEnd(() => {
            this.onLoaded(this.controller.getUrl());
          })
          .onErrorReceive((event: OnErrorReceiveEvent) => {
            if (!event.request.isMainFrame()) {
              return;
            }
            const url: string = event.request.getRequestUrl();
            const info: string = event.error.getErrorInfo();
            this.fail('界面加载失败：' + url + '（' + info + '）');
          })
          .onOverrideUrlLoading((request: WebResourceRequest) => {
            return this.handleOverrideUrl(request);
          })
          .onShowFileSelector((event: OnShowFileSelectorEvent) => {
            this.pickFiles(event);
            return true;
          })
      } else if (this.failed) {
        this.errorView()
      } else {
        this.loadingView()
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#FFFFFF')
  }
}
