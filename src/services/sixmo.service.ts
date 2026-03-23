import { access, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type FileChooser,
  type Locator,
  type Page,
} from "playwright";

import { createLogger, type Logger } from "../utils/logger";
import { retry } from "../utils/retry";

export interface FillSixmoFormInput {
  file_path: string;
}

export interface FillSixmoFormResult {
  success: true;
  id: string;
}

interface SixmoServiceOptions {
  baseUrl?: string;
  headless?: boolean;
  screenshotsDir?: string;
  videosDir?: string;
  logger?: Logger;
}

const RESULT_ID_PATTERNS: RegExp[] = [
  /\b(?:ID|Result ID|Result|Code)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{4,})\b/i,
  /\b([A-F0-9]{10,})\b/i,
  /\b([A-Z]{2,5}-\d{4,})\b/,
  /\b(\d{6,})\b/,
];

const TERMINAL_SCREEN_PATTERN = /\u043f\u0440\u043e\u0445\u043e\u0436\u0434\u0435\u043d\u0438\u0435 \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043d\u043e|\u0441\u0433\u0435\u043d\u0435\u0440\u0438\u0440\u043e\u0432\u0430\u043d\u043d\u044b\u0439 \u0438\u0434\u0435\u043d\u0442\u0438\u0444\u0438\u043a\u0430\u0442\u043e\u0440|\u0438\u0434\u0435\u043d\u0442\u0438\u0444\u0438\u043a\u0430\u0442\u043e\u0440 \u043f\u043e\u043a\u0430\u0437\u0430\u043d \u043d\u0438\u0436\u0435/i;

const TEXT_VALUE_RULES: Array<{ pattern: RegExp; value: string }> = [
  { pattern: /e-?mail/i, value: "agent@sixmo.local" },
  { pattern: /телефон|phone|mobile/i, value: "+79990000000" },
  { pattern: /имя|name/i, value: "AI Automation" },
  { pattern: /фамил|surname|last name/i, value: "Operator" },
  { pattern: /компан|company|организа/i, value: "OpenAI Demo" },
  { pattern: /сайт|website|url/i, value: "https://example.com" },
  { pattern: /город|city/i, value: "Moscow" },
  { pattern: /коммент|описан|details|message|note/i, value: "Автоматическая отправка формы через Playwright." },
];

const IGNORED_OPTION_PATTERNS = /выберите|select|placeholder|не выбрано|choose/i;
const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

class SixmoBrowserSession {
  public constructor(
    public readonly browser: Browser,
    public readonly context: BrowserContext,
    public readonly page: Page,
  ) {}

  public async close(): Promise<string | undefined> {
    const video = this.page.video();

    if (!this.page.isClosed()) {
      await this.page.close();
    }

    const videoPath = video ? await video.path().catch(() => undefined) : undefined;
    await this.context.close();
    await this.browser.close();
    return videoPath;
  }
}

export class SixmoService {
  private readonly baseUrl: string;
  private readonly headless: boolean;
  private readonly screenshotsDir: string;
  private readonly videosDir: string;
  private readonly logger: Logger;

  public constructor(options: SixmoServiceOptions = {}) {
    this.baseUrl = options.baseUrl ?? process.env.SIXMO_BASE_URL ?? "https://sixmo.ru/";
    this.headless = options.headless ?? (process.env.SIXMO_HEADLESS ?? "true") !== "false";
    this.screenshotsDir = options.screenshotsDir ?? path.resolve(process.cwd(), "artifacts", "screenshots");
    this.videosDir = options.videosDir ?? path.resolve(process.cwd(), "artifacts", "videos");
    this.logger = options.logger ?? createLogger("sixmo.service");
  }

  public async fillForm(input: FillSixmoFormInput): Promise<FillSixmoFormResult> {
    const resolvedFilePath = path.resolve(process.cwd(), input.file_path);
    await this.validateUploadFile(resolvedFilePath);
    await mkdir(this.screenshotsDir, { recursive: true });
    await mkdir(this.videosDir, { recursive: true });

    const session = await this.launchBrowser();

    try {
      await this.logger.info("Starting Sixmo form automation", {
        baseUrl: this.baseUrl,
        filePath: resolvedFilePath,
      });

      await session.page.goto(this.baseUrl, { waitUntil: "domcontentloaded" });
      await this.waitForPageReady(session.page);
      await this.captureStepScreenshot(session.page, "step-0-opened");

      await this.completeForm(session.page, resolvedFilePath);
      const id = await this.extractResultId(session.page);

      await this.captureStepScreenshot(session.page, "step-final-result");
      await this.logger.info("Sixmo form completed successfully", { id });

      return { success: true, id };
    } catch (error) {
      await this.captureErrorScreenshot(session.page);
      await this.logger.error("Sixmo form automation failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      const videoPath = await session.close();
      if (videoPath) {
        await this.logger.info("Saved Playwright session video", { videoPath });
      }
    }
  }

  private async validateUploadFile(filePath: string): Promise<void> {
    await access(filePath);

    const fileInfo = await stat(filePath);
    const extension = path.extname(filePath).toLowerCase();
    const allowedExtensions = new Set([".txt", ".md", ".json"]);

    if (!allowedExtensions.has(extension)) {
      throw new Error("Sixmo accepts only .txt, .md, or .json files on the upload step.");
    }

    if (fileInfo.size > 50 * 1024) {
      throw new Error("Sixmo upload file must be 50 KB or smaller.");
    }
  }

  private async launchBrowser(): Promise<SixmoBrowserSession> {
    const browser = await this.launchBrowserInstance();

    const context = await browser.newContext({
      acceptDownloads: false,
      locale: "ru-RU",
      timezoneId: "Europe/Moscow",
      userAgent: DEFAULT_USER_AGENT,
      extraHTTPHeaders: {
        "Accept-Language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7",
      },
      recordVideo: {
        dir: this.videosDir,
        size: { width: 1440, height: 1080 },
      },
      screen: { width: 1440, height: 1080 },
      viewport: { width: 1440, height: 1080 },
    });

    await this.hardenBrowserContext(context);

    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.setDefaultNavigationTimeout(30_000);

    return new SixmoBrowserSession(browser, context, page);
  }

  private async launchBrowserInstance(): Promise<Browser> {
    const launchOptions = {
      headless: this.headless,
      args: [
        "--disable-blink-features=AutomationControlled",
        "--disable-features=IsolateOrigins,site-per-process",
      ],
    };

    try {
      const browser = await chromium.launch({
        ...launchOptions,
        channel: "chrome",
      });
      await this.logger.info("Launched browser with Chrome channel");
      return browser;
    } catch (error) {
      await this.logger.warn("Chrome channel launch failed, falling back to bundled Chromium", {
        error: error instanceof Error ? error.message : String(error),
      });
      return chromium.launch(launchOptions);
    }
  }

  private async hardenBrowserContext(context: BrowserContext): Promise<void> {
    await context.addInitScript(() => {
      const navigatorProto = Object.getPrototypeOf(window.navigator);
      const pluginArray = [1, 2, 3, 4, 5];
      const originalQuery = window.navigator.permissions?.query?.bind(window.navigator.permissions);

      Object.defineProperty(navigatorProto, "webdriver", {
        configurable: true,
        get: () => undefined,
      });

      Object.defineProperty(navigatorProto, "platform", {
        configurable: true,
        get: () => "Win32",
      });

      Object.defineProperty(navigatorProto, "vendor", {
        configurable: true,
        get: () => "Google Inc.",
      });

      Object.defineProperty(navigatorProto, "languages", {
        configurable: true,
        get: () => ["ru-RU", "ru", "en-US", "en"],
      });

      Object.defineProperty(navigatorProto, "plugins", {
        configurable: true,
        get: () => pluginArray,
      });

      Object.defineProperty(window, "chrome", {
        configurable: true,
        value: (window as Window & { chrome?: unknown }).chrome ?? {
          runtime: {},
          app: {},
        },
      });

      Object.defineProperty(window, "__playwright__binding__", {
        configurable: true,
        get: () => undefined,
      });

      Object.defineProperty(window, "__pwInitScripts", {
        configurable: true,
        get: () => undefined,
      });

      if (originalQuery) {
        window.navigator.permissions.query = async (parameters: PermissionDescriptor) => {
          if (parameters.name === "notifications") {
            return {
              name: parameters.name,
              state: Notification.permission,
              onchange: null,
              addEventListener: () => undefined,
              removeEventListener: () => undefined,
              dispatchEvent: () => false,
            } as unknown as PermissionStatus;
          }

          return originalQuery(parameters);
        };
      }
    });
  }

  private async completeForm(page: Page, filePath: string): Promise<void> {
    let stepNumber = 1;

    while (stepNumber <= 10) {
      await this.waitForPageReady(page);
      await this.captureStepScreenshot(page, `step-${stepNumber}-before`);

      if (await this.hasResult(page)) {
        return;
      }

      await this.fillVisibleInputs(page, filePath);
      await this.waitForLoaderToDisappear(page);
      await this.fillVisibleInputs(page, filePath);

      const advanced = await this.advanceToNextStep(page, stepNumber);
      await this.captureStepScreenshot(page, `step-${stepNumber}-after`);

      if (!advanced) {
        if ((await this.waitForTerminalResult(page)) || (await this.hasResult(page))) {
          return;
        }

        throw new Error(`Unable to advance from step ${stepNumber}.`);
      }

      stepNumber += 1;
    }

    if (!(await this.hasResult(page))) {
      throw new Error("The form did not reach a terminal result state.");
    }
  }

  private async fillVisibleInputs(page: Page, filePath: string): Promise<void> {
    await this.fillFileInputs(page, filePath);
    await this.fillTextInputs(page);
    await this.fillCheckboxes(page);
    await this.fillNativeSelects(page);
    await this.fillComboboxes(page);
    await this.selectRadioGroups(page);
    await this.logVisibleFormState(page);
  }

  private async fillFileInputs(page: Page, filePath: string): Promise<void> {
    const fileInputs = page.locator("input[type='file']");
    const fileInputCount = await fileInputs.count();

    if (fileInputCount > 0) {
      for (let index = 0; index < fileInputCount; index += 1) {
        const input = fileInputs.nth(index);
        const existingFileCount = await input
          .evaluate((element) => (element as HTMLInputElement).files?.length ?? 0)
          .catch(() => 0);

        if (existingFileCount > 0) {
          continue;
        }

        await retry(
          async () => {
            await input.setInputFiles(filePath);
          },
          {
            retries: 3,
            onRetry: async ({ attempt, error, delayMs }) => {
              await this.logger.warn("Retrying file input upload", {
                attempt,
                delayMs,
                filePath,
                error: error instanceof Error ? error.message : String(error),
              });
            },
          },
        );
      }

      return;
    }

    const trigger = page
      .getByRole("button", { name: /\u0437\u0430\u0433\u0440\u0443\u0437|upload|\u0432\u044b\u0431\u0440\u0430\u0442\u044c \u0444\u0430\u0439\u043b|\u043f\u0440\u0438\u043a\u0440\u0435\u043f/i })
      .first();

    if (!(await trigger.isVisible().catch(() => false))) {
      return;
    }

    await this.logger.info("Uploading file via chooser fallback", { filePath });

    const chooserPromise = page.waitForEvent("filechooser", { timeout: 5_000 }).catch(() => undefined);
    await trigger.click();
    const chooser: FileChooser | undefined = await chooserPromise;

    if (chooser) {
      await chooser.setFiles(filePath);
    }
  }

  private async fillTextInputs(page: Page): Promise<void> {
    const labels = await page.locator("label:visible").allInnerTexts();
    const uniqueLabels = Array.from(new Set(labels.map((value) => value.trim()).filter(Boolean)));

    for (const label of uniqueLabels) {
      const locator = page.getByLabel(new RegExp(this.escapeForRegExp(label), "i")).first();
      if (!(await locator.isVisible().catch(() => false))) {
        continue;
      }

      const tagName = await locator.evaluate((element) => element.tagName.toLowerCase()).catch(() => "");
      const isContentEditable = await locator.evaluate((element) => (element as HTMLElement).isContentEditable).catch(() => false);
      if (!["input", "textarea"].includes(tagName) && !isContentEditable) {
        continue;
      }

      const inputType = (await locator.getAttribute("type")) ?? "text";
      if (["hidden", "file", "checkbox", "radio"].includes(inputType)) {
        continue;
      }

      const currentValue = await locator.inputValue().catch(() => "");
      if (currentValue.trim().length > 0) {
        continue;
      }

      await this.fillFieldWithRetry(locator, label, this.resolveTextValue(label));
    }

    const textboxCount = await page.getByRole("textbox").count();
    for (let index = 0; index < textboxCount; index += 1) {
      const textbox = page.getByRole("textbox").nth(index);
      if (!(await textbox.isVisible().catch(() => false))) {
        continue;
      }

      const currentValue = await textbox.inputValue().catch(() => "");
      if (currentValue.trim()) {
        continue;
      }

      const ariaLabel = (await textbox.getAttribute("aria-label")) ?? `textbox-${index + 1}`;
      await this.fillFieldWithRetry(textbox, ariaLabel, this.resolveTextValue(ariaLabel));
    }
  }

  private async fillFieldWithRetry(locator: Locator, label: string, value: string): Promise<void> {
    await retry(
      async () => {
        await locator.fill(value);
      },
      {
        retries: 3,
        onRetry: async ({ attempt, error, delayMs }) => {
          await this.logger.warn("Retrying text input fill", {
            label,
            attempt,
            delayMs,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      },
    );
  }

  private async fillCheckboxes(page: Page): Promise<void> {
    const patterns = [/соглас/i, /agree/i, /policy/i, /услов/i];

    for (const pattern of patterns) {
      const checkboxByRole = page.getByRole("checkbox", { name: pattern }).first();
      if (await checkboxByRole.isVisible().catch(() => false)) {
        const checked = await checkboxByRole.isChecked().catch(() => false);
        if (!checked) {
          await checkboxByRole.check();
        }
        continue;
      }

      const checkboxByLabel = page.getByLabel(pattern).first();
      if (await checkboxByLabel.isVisible().catch(() => false)) {
        const checked = await checkboxByLabel.isChecked().catch(() => false);
        if (!checked) {
          await checkboxByLabel.check();
        }
      }
    }
  }

  private async fillNativeSelects(page: Page): Promise<void> {
    const selectCount = await page.locator("select:visible").count();

    for (let index = 0; index < selectCount; index += 1) {
      const select = page.locator("select:visible").nth(index);
      const selectedValue = await select.inputValue().catch(() => "");
      if (selectedValue) {
        continue;
      }

      const options = await select.locator("option").evaluateAll((nodes) =>
        nodes.map((node) => ({
          value: (node as HTMLOptionElement).value,
          label: ((node as HTMLOptionElement).label || node.textContent || "").trim(),
        })),
      );

      const candidate = options.find((option) => option.value && !IGNORED_OPTION_PATTERNS.test(option.label));
      if (!candidate) {
        continue;
      }

      await retry(
        async () => {
          await select.selectOption(candidate.value);
        },
        {
          retries: 3,
          onRetry: async ({ attempt, error, delayMs }) => {
            await this.logger.warn("Retrying native select option", {
              attempt,
              delayMs,
              error: error instanceof Error ? error.message : String(error),
            });
          },
        },
      );
    }
  }

  private async fillComboboxes(page: Page): Promise<void> {
    const comboCount = await page.getByRole("combobox").count();

    for (let index = 0; index < comboCount; index += 1) {
      const combobox = page.getByRole("combobox").nth(index);
      if (!(await combobox.isVisible().catch(() => false))) {
        continue;
      }

      const tagName = await combobox.evaluate((element) => element.tagName.toLowerCase()).catch(() => "");
      if (tagName === "select") {
        continue;
      }

      const textValue = ((await combobox.textContent().catch(() => "")) ?? "").trim();
      if (textValue && !IGNORED_OPTION_PATTERNS.test(textValue)) {
        continue;
      }

      const selected = await retry(
        async () => {
          await combobox.click();
          return this.pickVisibleOption(page);
        },
        {
          retries: 2,
          onRetry: async ({ attempt, error, delayMs }) => {
            await this.logger.warn("Retrying combobox selection", {
              attempt,
              delayMs,
              error: error instanceof Error ? error.message : String(error),
            });
          },
        },
      ).catch(async () => this.fallbackSelectDropdown(page));

      if (!selected) {
        await this.logger.warn("No combobox option selected", { index });
      }
    }
  }

  private async pickVisibleOption(page: Page): Promise<boolean> {
    const roleOptions = page.getByRole("option");
    const roleOptionCount = await roleOptions.count();

    for (let index = 0; index < roleOptionCount; index += 1) {
      const option = roleOptions.nth(index);
      const text = ((await option.textContent().catch(() => "")) ?? "").trim();
      if (!(await option.isVisible().catch(() => false)) || !text || IGNORED_OPTION_PATTERNS.test(text)) {
        continue;
      }

      await option.click();
      return true;
    }

    return false;
  }

  private async fallbackSelectDropdown(page: Page): Promise<boolean> {
    const triggers = [
      page.locator("[aria-haspopup='listbox']:visible"),
      page.locator("[data-state='open']"),
    ];

    for (const trigger of triggers) {
      if (await trigger.first().isVisible().catch(() => false)) {
        const clicked = await this.clickFirstUsable(page.locator("li:visible"));
        if (clicked) {
          return true;
        }

        const buttonClicked = await this.clickFirstUsable(page.locator("button:visible"));
        if (buttonClicked) {
          return true;
        }
      }
    }

    return false;
  }

  private async clickFirstUsable(locator: Locator): Promise<boolean> {
    const count = await locator.count();
    for (let index = 0; index < count; index += 1) {
      const item = locator.nth(index);
      const text = ((await item.textContent().catch(() => "")) ?? "").trim();
      if (!text || IGNORED_OPTION_PATTERNS.test(text)) {
        continue;
      }

      await item.click();
      return true;
    }

    return false;
  }

  private async selectRadioGroups(page: Page): Promise<void> {
    const radioCount = await page.getByRole("radio").count();
    if (radioCount === 0) {
      return;
    }

    const chosenGroupNames = new Set<string>();

    for (let index = 0; index < radioCount; index += 1) {
      const radio = page.getByRole("radio").nth(index);
      if (!(await radio.isVisible().catch(() => false))) {
        continue;
      }

      const groupName = (await radio.getAttribute("name")) ?? `group-${index}`;
      if (chosenGroupNames.has(groupName)) {
        continue;
      }

      if (!(await radio.isChecked().catch(() => false))) {
        await radio.check().catch(async () => {
          await radio.click();
        });
      }

      chosenGroupNames.add(groupName);
    }
  }

  private async hasUploadControl(page: Page): Promise<boolean> {
    if ((await page.locator("input[type='file']").count()) > 0) {
      return true;
    }

    const uploadButton = page
      .getByRole("button", { name: /загруз|upload|выбрать файл|прикреп/i })
      .first();

    if (await uploadButton.isVisible().catch(() => false)) {
      return true;
    }

    const uploadLabel = page.getByLabel(/загруз|upload|выбрать файл|прикреп/i).first();
    return uploadLabel.isVisible().catch(() => false);
  }

  private async uploadFile(page: Page, filePath: string): Promise<void> {
    await this.logger.info("Uploading file on active upload step", { filePath });

    const input = page.locator("input[type='file']").first();
    if ((await input.count()) > 0) {
      await input.setInputFiles(filePath);
      return;
    }

    const trigger = page
      .getByRole("button", { name: /загруз|upload|выбрать файл|прикреп/i })
      .first();

    if (!(await trigger.isVisible().catch(() => false))) {
      throw new Error("File upload control was not found on step 2.");
    }

    const chooserPromise = page.waitForEvent("filechooser");
    await trigger.click();
    const chooser: FileChooser = await chooserPromise;
    await chooser.setFiles(filePath);
  }

  private async advanceToNextStep(page: Page, stepNumber: number): Promise<boolean> {
    const initialUrl = page.url();
    const initialMarker = await this.captureStepMarker(page);
    const buttonPatterns = [
      /начать/i,
      /start/i,
      /задани/i,
      /далее/i,
      /продолжить/i,
      /следующ/i,
      /next/i,
      /submit/i,
      /отправить/i,
      /завершить/i,
      /готово/i,
      /перейти/i,
      /зафиксировать/i,
      /идентификатор/i,
    ];

    for (const pattern of buttonPatterns) {
      const button = page.getByRole("button", { name: pattern }).first();
      if (!(await button.isVisible().catch(() => false))) {
        continue;
      }

      await this.clickAndWaitForNextStep(button, page, stepNumber, initialUrl, initialMarker);
      return true;
    }

    const fallbackButtons = page.locator("button:visible, [role='button']:visible, input[type='submit']:visible, input[type='button']:visible");
    const fallbackCount = await fallbackButtons.count();

    for (let index = 0; index < fallbackCount; index += 1) {
      const button = fallbackButtons.nth(index);
      const label = ((await button.textContent().catch(() => "")) ?? (await button.getAttribute("value").catch(() => "")) ?? "").trim();
      if (!label || !buttonPatterns.some((pattern) => pattern.test(label))) {
        continue;
      }

      await this.clickAndWaitForNextStep(button, page, stepNumber, initialUrl, initialMarker);
      return true;
    }

    if (await this.isTransitionLoaderVisible(page)) {
      await this.waitForStepTransition(page, initialUrl, initialMarker);
      return true;
    }

    return this.waitForTerminalResult(page);
  }

  private async clickAndWaitForNextStep(
    button: Locator,
    page: Page,
    stepNumber: number,
    previousUrl: string,
    previousMarker: string,
  ): Promise<void> {
    await retry(
      async () => {
        await button.click();
      },
      {
        retries: 3,
        onRetry: async ({ attempt, error, delayMs }) => {
          await this.logger.warn("Retrying next-step click", {
            stepNumber,
            attempt,
            delayMs,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      },
    );

    await this.waitForStepTransition(page, previousUrl, previousMarker);
  }

  private async waitForStepTransition(page: Page, previousUrl: string, previousMarker: string): Promise<void> {
    const startedAt = Date.now();
    const randomizedBufferMs = 150 + Math.floor(Math.random() * 550);
    let loaderWasSeen = false;

    while (Date.now() - startedAt < 30_000) {
      loaderWasSeen = loaderWasSeen || (await this.isTransitionLoaderVisible(page));
      await this.waitForLoaderToDisappear(page);
      await page.waitForLoadState("networkidle").catch(() => undefined);

      const enoughTimeElapsed = Date.now() - startedAt >= randomizedBufferMs;
      const urlChanged = page.url() !== previousUrl;
      const resultVisible = await this.hasResult(page);
      const currentMarker = await this.captureStepMarker(page);
      const markerChanged = currentMarker !== previousMarker;

      if (enoughTimeElapsed && (urlChanged || resultVisible || markerChanged)) {
        return;
      }

      if (enoughTimeElapsed && loaderWasSeen) {
        await this.logger.info("Transition settled after loader cycle", {
          previousMarker,
          currentMarker,
          previousUrl,
          currentUrl: page.url(),
        });
        return;
      }
    }

    throw new Error("Timed out waiting for the next Sixmo step to become ready.");
  }

  private async waitForPageReady(page: Page): Promise<void> {
    await page.waitForLoadState("domcontentloaded");
    await this.waitForLoaderToDisappear(page);
  }

  private async isTransitionLoaderVisible(page: Page): Promise<boolean> {
    const loaderPattern = /подготавливается|подготовка этапа|собираю интерфейс|загружаю идентификатор|рисую результат/i;
    const statusLoader = page.getByRole("status").first();
    const textLoader = page.getByText(loaderPattern).first();

    return (await statusLoader.isVisible().catch(() => false)) || (await textLoader.isVisible().catch(() => false));
  }

  private async waitForLoaderToDisappear(page: Page): Promise<void> {
    const loaderPattern = /подготавливается|подготовка этапа|собираю интерфейс|загружаю идентификатор|рисую результат/i;
    const statusLoader = page.getByRole("status").first();
    const textLoader = page.getByText(loaderPattern).first();

    if (await statusLoader.isVisible().catch(() => false)) {
      await statusLoader.waitFor({ state: "hidden", timeout: 30_000 }).catch(() => undefined);
    }

    if (await textLoader.isVisible().catch(() => false)) {
      await textLoader.waitFor({ state: "hidden", timeout: 30_000 }).catch(() => undefined);
    }

    await page.waitForFunction(
      (patternSource) => {
        const bodyText = document.body?.innerText ?? "";
        return !(new RegExp(patternSource, "i")).test(bodyText);
      },
      loaderPattern.source,
      { timeout: 30_000 },
    );
  }

  private async hasResult(page: Page): Promise<boolean> {
    const content = await page.locator("body").innerText().catch(() => "");
    return RESULT_ID_PATTERNS.some((pattern) => pattern.test(content)) || TERMINAL_SCREEN_PATTERN.test(content);
  }

  private async waitForTerminalResult(page: Page): Promise<boolean> {
    try {
      await page.waitForFunction(
        ({ resultPatterns, terminalPattern }) => {
          const content = document.body?.innerText ?? "";
          return (
            new RegExp(terminalPattern, "i").test(content) ||
            resultPatterns.some((pattern) => new RegExp(pattern, "i").test(content))
          );
        },
        {
          resultPatterns: RESULT_ID_PATTERNS.map((pattern) => pattern.source),
          terminalPattern: TERMINAL_SCREEN_PATTERN.source,
        },
        { timeout: 5_000 },
      );

      return true;
    } catch {
      return false;
    }
  }

  private async extractResultId(page: Page): Promise<string> {
    const bodyText = await page.locator("body").innerText();
    for (const pattern of RESULT_ID_PATTERNS) {
      const match = bodyText.match(pattern);
      if (match?.[1]) {
        return match[1];
      }
    }

    throw new Error("Could not extract the final result ID from the page.");
  }

  private async captureStepScreenshot(page: Page, name: string): Promise<void> {
    const filePath = path.join(this.screenshotsDir, `${this.timestamp()}-${name}.png`);
    await page.screenshot({ path: filePath, fullPage: true });
    await this.logger.info("Saved screenshot", { filePath });
  }

  private async captureErrorScreenshot(page: Page): Promise<void> {
    try {
      await this.captureStepScreenshot(page, "error");
    } catch (error) {
      await this.logger.warn("Unable to save error screenshot", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async captureStepMarker(page: Page): Promise<string> {
    const heading = await page.getByRole("heading").first().textContent().catch(() => "");
    const progressText = await page.locator("body").innerText().catch(() => "");
    return `${heading ?? ""}::${progressText.slice(0, 800)}`;
  }

  private async logVisibleFormState(page: Page): Promise<void> {
    const state = await page.evaluate(() => {
      const isVisible = (element: Element): boolean => {
        const htmlElement = element as HTMLElement;
        const style = window.getComputedStyle(htmlElement);
        const rect = htmlElement.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };

      const textInputs = Array.from(document.querySelectorAll("input[type='text'], textarea")).filter(isVisible);
      const selects = Array.from(document.querySelectorAll("select")).filter(isVisible);
      const fileInputs = Array.from(document.querySelectorAll("input[type='file']")).filter(isVisible);

      return {
        emptyTextInputs: textInputs.filter((element) => !(element as HTMLInputElement | HTMLTextAreaElement).value.trim()).length,
        emptySelects: selects.filter((element) => !((element as HTMLSelectElement).value || "").trim()).length,
        attachedFiles: fileInputs.filter((element) => ((element as HTMLInputElement).files?.length ?? 0) > 0).length,
        visibleFileInputs: fileInputs.length,
        visibleSelects: selects.length,
        visibleTextInputs: textInputs.length,
      };
    });

    await this.logger.info("Visible form state", state);
  }

  private resolveTextValue(label: string): string {
    const normalized = label.trim();
    const rule = TEXT_VALUE_RULES.find((candidate) => candidate.pattern.test(normalized));
    return rule?.value ?? "Автозаполнение";
  }

  private escapeForRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  private timestamp(): string {
    return new Date().toISOString().replace(/[:.]/g, "-");
  }
}









