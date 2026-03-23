import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

export type LogLevel = "INFO" | "WARN" | "ERROR";

export interface Logger {
  info(message: string, meta?: Record<string, unknown>): Promise<void>;
  warn(message: string, meta?: Record<string, unknown>): Promise<void>;
  error(message: string, meta?: Record<string, unknown>): Promise<void>;
  child(scope: string): Logger;
}

class FileLogger implements Logger {
  private readonly logFilePath: string;

  public constructor(
    private readonly scope: string,
    baseDir: string = path.resolve(process.cwd(), "logs"),
  ) {
    this.logFilePath = path.join(baseDir, "app.log");
  }

  public async info(message: string, meta?: Record<string, unknown>): Promise<void> {
    await this.write("INFO", message, meta);
  }

  public async warn(message: string, meta?: Record<string, unknown>): Promise<void> {
    await this.write("WARN", message, meta);
  }

  public async error(message: string, meta?: Record<string, unknown>): Promise<void> {
    await this.write("ERROR", message, meta);
  }

  public child(scope: string): Logger {
    return new FileLogger(`${this.scope}:${scope}`, path.dirname(this.logFilePath));
  }

  private async write(level: LogLevel, message: string, meta?: Record<string, unknown>): Promise<void> {
    await mkdir(path.dirname(this.logFilePath), { recursive: true });

    const payload = {
      timestamp: new Date().toISOString(),
      level,
      scope: this.scope,
      message,
      ...(meta ? { meta } : {}),
    };

    await appendFile(this.logFilePath, `${JSON.stringify(payload)}\n`, "utf8");
  }
}

export function createLogger(scope: string): Logger {
  return new FileLogger(scope);
}
