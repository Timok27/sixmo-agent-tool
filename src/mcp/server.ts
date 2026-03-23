import express, { type Request, type Response } from "express";

import { SixmoService, type FillSixmoFormInput } from "../services/sixmo.service";
import { createLogger } from "../utils/logger";

export function createServer(): express.Express {
  const app = express();
  const logger = createLogger("mcp.server");
  const service = new SixmoService();

  app.use(express.json({ limit: "10mb" }));

  app.get("/health", (_request: Request, response: Response) => {
    response.json({ ok: true });
  });

  app.post("/tools/fill_sixmo_form", async (request: Request, response: Response) => {
    const body = request.body as Partial<FillSixmoFormInput>;

    if (!body.file_path || typeof body.file_path !== "string") {
      response.status(400).json({
        success: false,
        error: "Body must include a string field: file_path",
      });
      return;
    }

    try {
      const result = await service.fillForm({ file_path: body.file_path });
      response.json(result);
    } catch (error) {
      await logger.error("fill_sixmo_form request failed", {
        error: error instanceof Error ? error.message : String(error),
      });

      response.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  });

  return app;
}

if (require.main === module) {
  const app = createServer();
  const port = Number(process.env.PORT ?? 3000);

  app.listen(port, () => {
    void createLogger("mcp.server").info("HTTP server started", { port });
  });
}
