import OpenAI from "openai";

import { ToolRunner } from "./toolRunner";
import { createLogger } from "../utils/logger";

export interface AgentRunInput {
  userRequest: string;
}

export interface AgentRunResult {
  success: true;
  id: string;
}

export class SixmoAgent {
  private readonly client: OpenAI;
  private readonly toolRunner = new ToolRunner();
  private readonly logger = createLogger("agent");

  public constructor(apiKey: string = process.env.OPENAI_API_KEY ?? "") {
    if (!apiKey) {
      throw new Error("OPENAI_API_KEY is required to run the Sixmo agent.");
    }

    this.client = new OpenAI({ apiKey });
  }

  public async run(input: AgentRunInput): Promise<AgentRunResult> {
    const messages: any[] = [
      {
        role: "system",
        content:
          "You are an automation agent. Use the fill_sixmo_form tool whenever the user wants to submit or automate the Sixmo form. Respond with the tool result only after the tool succeeds.",
      },
      {
        role: "user",
        content: input.userRequest,
      },
    ];

    for (let turn = 0; turn < 5; turn += 1) {
      const response = await this.client.chat.completions.create({
        model: "gpt-5.4",
        messages,
        tools: this.toolRunner.definitions as any,
        tool_choice: "auto",
      });

      const assistantMessage = response.choices[0]?.message;
      if (!assistantMessage) {
        throw new Error("OpenAI did not return a message.");
      }

      messages.push({
        role: "assistant",
        content: assistantMessage.content ?? "",
        tool_calls: assistantMessage.tool_calls,
      });

      if (!assistantMessage.tool_calls || assistantMessage.tool_calls.length === 0) {
        throw new Error(`Agent did not call the required tool. Final response: ${assistantMessage.content ?? ""}`);
      }

      for (const toolCall of assistantMessage.tool_calls) {
        if (toolCall.type !== "function") {
          continue;
        }

        const result = await this.toolRunner.run(toolCall.function.name, toolCall.function.arguments);
        await this.logger.info("Tool execution completed", { result });

        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: JSON.stringify(result),
        });

        return result;
      }
    }

    throw new Error("Agent exceeded the maximum function-calling turns.");
  }
}
