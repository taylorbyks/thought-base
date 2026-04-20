import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createThoughtBaseMcpServer } from "./server.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

async function invokeTool(server: ReturnType<typeof createThoughtBaseMcpServer>, name: string, args: object) {
  // The MCP SDK exposes handlers via a private map; we reach for them via the
  // documented handler registration path by re-sending a matching request shape.
  // Simpler: unit-test through the public request handler contract.
  const handler = (server as unknown as {
    _requestHandlers: Map<string, (req: unknown) => Promise<unknown>>;
  })._requestHandlers.get("tools/call");
  if (!handler) throw new Error("no call handler");
  return handler({
    method: "tools/call",
    params: { name, arguments: args },
  }) as Promise<{ content: { type: string; text: string }[]; isError?: boolean }>;
}
async function listTools(server: ReturnType<typeof createThoughtBaseMcpServer>) {
  const handler = (server as unknown as {
    _requestHandlers: Map<string, (req: unknown) => Promise<unknown>>;
  })._requestHandlers.get("tools/list");
  if (!handler) throw new Error("no list handler");
  return handler({ method: "tools/list", params: {} }) as Promise<{
    tools: { name: string; description: string }[];
  }>;
}

let vaultRoot: string;
beforeEach(async () => {
  vaultRoot = await mkdtemp(join(tmpdir(), "tb-mcp-"));
  await mkdir(join(vaultRoot, "wiki", "concepts"), { recursive: true });
  await writeFile(
    join(vaultRoot, "wiki", "index.md"),
    "# Wiki\n- [[Karl Popper]]\n- [[Falsifiability]]\n",
  );
  await writeFile(
    join(vaultRoot, "wiki", "concepts", "karl-popper.md"),
    "# Karl Popper\n\nAustrian-British philosopher. Known for falsifiability.\n",
  );
  await writeFile(
    join(vaultRoot, "wiki", "concepts", "falsifiability.md"),
    "# Falsifiability\n\nPopper's demarcation criterion.\n",
  );
});
afterEach(async () => {
  await rm(vaultRoot, { recursive: true, force: true });
});

// The MCP SDK registers handlers on a private map; these tests reach into it
// so we can exercise tool dispatch without spinning up stdio. Uses:
// createThoughtBaseMcpServer → _requestHandlers → call the tool handler.
describe("ThoughtBase MCP server", () => {
  it("list_tools returns the three vault-reader tools", async () => {
    const server = createThoughtBaseMcpServer({ vaultRoot });
    const result = await listTools(server);
    expect(result.tools.map((t) => t.name).sort()).toEqual([
      "list_wiki",
      "read_wiki",
      "search_wiki",
    ]);
  });

  it("read_wiki returns file contents for a valid vault path", async () => {
    const server = createThoughtBaseMcpServer({ vaultRoot });
    const out = await invokeTool(server, "read_wiki", { path: "wiki/concepts/karl-popper.md" });
    const text = out.content[0]!.text;
    expect(text).toContain("Austrian-British philosopher");
    expect(out.isError).toBeFalsy();
  });

  it("read_wiki refuses paths outside the vault", async () => {
    const server = createThoughtBaseMcpServer({ vaultRoot });
    const out = await invokeTool(server, "read_wiki", { path: "../../etc/passwd" });
    expect(out.isError).toBe(true);
    expect(out.content[0]!.text).toMatch(/outside/i);
  });

  it("list_wiki enumerates a directory", async () => {
    const server = createThoughtBaseMcpServer({ vaultRoot });
    const out = await invokeTool(server, "list_wiki", { path: "wiki/concepts" });
    const text = out.content[0]!.text;
    expect(text).toContain("karl-popper.md");
    expect(text).toContain("falsifiability.md");
  });

  it("search_wiki finds matches across pages and includes file:line", async () => {
    const server = createThoughtBaseMcpServer({ vaultRoot });
    const out = await invokeTool(server, "search_wiki", { query: "Popper" });
    const text = out.content[0]!.text;
    expect(text).toMatch(/hit/);
    expect(text).toContain("karl-popper.md");
    expect(text).toMatch(/:\d+/); // has a line number
  });

  it("returns a friendly error when no vault is discoverable", async () => {
    const server = createThoughtBaseMcpServer({ cwd: "/tmp-nowhere-under-any-vault" });
    const out = await invokeTool(server, "read_wiki", { path: "wiki/index.md" });
    expect(out.isError).toBe(true);
    expect(out.content[0]!.text).toMatch(/no \.thoughtbase\/ vault/i);
  });
});

// Silence "declared but unused" on the imports we only need for type consistency.
void CallToolRequestSchema;
void ListToolsRequestSchema;
