import { SixmoService } from "../src/services/sixmo.service";

function getFilePath(): string {
  const fileArgIndex = process.argv.indexOf("--file");
  if (fileArgIndex === -1 || !process.argv[fileArgIndex + 1]) {
    throw new Error("Usage: npm run test:run -- --file <path>");
  }

  return process.argv[fileArgIndex + 1];
}

async function main(): Promise<void> {
  const service = new SixmoService({
    headless: (process.env.SIXMO_HEADLESS ?? "true") !== "false",
  });

  const result = await service.fillForm({
    file_path: getFilePath(),
  });

  console.log(JSON.stringify(result, null, 2));
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
