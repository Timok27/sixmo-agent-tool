import { SixmoAgent } from "./agent/agent";
import { SixmoService } from "./services/sixmo.service";

interface CliArgs {
  filePath?: string;
  mode: "service" | "agent";
}

function parseArgs(argv: string[]): CliArgs {
  const args = [...argv];
  let filePath: string | undefined;
  let mode: "service" | "agent" = "service";

  while (args.length > 0) {
    const current = args.shift();
    if (current === "--file") {
      filePath = args.shift();
      continue;
    }

    if (current === "--mode") {
      const next = args.shift();
      if (next === "service" || next === "agent") {
        mode = next;
      }
    }
  }

  return { filePath, mode };
}

async function main(): Promise<void> {
  const { filePath, mode } = parseArgs(process.argv.slice(2));

  if (!filePath) {
    throw new Error("Provide a file with --file <path>.");
  }

  if (mode === "agent") {
    const agent = new SixmoAgent();
    const result = await agent.run({
      userRequest: `Submit the Sixmo form using the file at path: ${filePath}`,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const service = new SixmoService();
  const result = await service.fillForm({ file_path: filePath });
  console.log(JSON.stringify(result, null, 2));
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
