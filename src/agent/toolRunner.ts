import { SixmoTool, SIXMO_TOOL_NAME } from "../tools/sixmo.tool";
import type { FillSixmoFormResult } from "../services/sixmo.service";
import { createLogger } from "../utils/logger";

export class ToolRunner {
  private readonly tool = new SixmoTool();
  private readonly logger = createLogger("agent.toolRunner");

  public get definitions(): unknown[] {
    return [this.tool.definition];
  }

  public async run(toolName: string, rawArguments: string): Promise<FillSixmoFormResult> {
    await this.logger.info("Running tool call", { toolName, rawArguments });

    if (toolName !== SIXMO_TOOL_NAME) {
      throw new Error(`Unsupported tool: ${toolName}`);
    }

    const parsedArguments = JSON.parse(rawArguments) as { file_path: string };
    return this.tool.execute(parsedArguments);
  }
}
