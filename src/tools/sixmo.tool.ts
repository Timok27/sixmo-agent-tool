import { SixmoService, type FillSixmoFormInput, type FillSixmoFormResult } from "../services/sixmo.service";
import { createLogger } from "../utils/logger";

export const SIXMO_TOOL_NAME = "fill_sixmo_form";

export const sixmoToolDefinition = {
  type: "function",
  function: {
    name: SIXMO_TOOL_NAME,
    description: "Fill the multi-step form at sixmo.ru, upload a file, and return the final result ID.",
    parameters: {
      type: "object",
      properties: {
        file_path: {
          type: "string",
          description: "Absolute or relative path to the file that should be uploaded on step 2.",
        },
      },
      required: ["file_path"],
      additionalProperties: false,
    },
  },
} as const;

export class SixmoTool {
  private readonly service: SixmoService;
  private readonly logger = createLogger("sixmo.tool");

  public constructor(service: SixmoService = new SixmoService()) {
    this.service = service;
  }

  public get definition(): typeof sixmoToolDefinition {
    return sixmoToolDefinition;
  }

  public async execute(input: FillSixmoFormInput): Promise<FillSixmoFormResult> {
    await this.logger.info("Executing Sixmo tool", { input });
    return this.service.fillForm(input);
  }
}
