#!/usr/bin/env node
import { runMcpStdio } from "./server.js";

runMcpStdio().catch((err) => {
  console.error("[thoughtbase-mcp]", err instanceof Error ? err.message : err);
  process.exit(1);
});
