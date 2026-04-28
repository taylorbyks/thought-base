import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { discoverVault } from "../core/state/vault.js";
import { vaultPaths } from "../core/state/paths.js";
import { resolveInsideVault } from "./sandbox.js";
import { searchVault } from "./search.js";

/**
 * Create an MCP server that exposes three thin tools for reading a ThoughtBase
 * vault: read_wiki, list_wiki, search_wiki. Every path is validated to stay
 * inside the vault — no filesystem escape.
 *
 * Vault location is discovered by walking up from `cwd` until a `.thoughtbase/`
 * directory is found (git-style). Callers can override by passing `vaultRoot`.
 */
export interface McpServerOptions {
  vaultRoot?: string;
  cwd?: string;
}

export function createThoughtBaseMcpServer(opts: McpServerOptions = {}): Server {
  const cwd = opts.cwd ?? process.cwd();
  const vaultRoot = opts.vaultRoot ?? discoverVault(cwd);

  const server = new Server(
    {
      name: "thoughtbase",
      version: "0.0.2",
    },
    {
      capabilities: { tools: {} },
      // Server-level instructions: surfaced to the model alongside tool
      // schemas. This is the most reliable lever to bias Claude toward
      // checking local notes BEFORE WebSearch / Grep / WebFetch.
      instructions:
        "ThoughtBase is the user's local knowledge wiki — markdown pages built " +
        "from their own notes, papers, and documents. ALWAYS try `search_wiki` " +
        "(or `list_wiki` for orientation) BEFORE WebSearch, WebFetch, or general " +
        "web tools when the user asks about a name, topic, concept, project, " +
        "person, paper, or anything that could plausibly be in their notes. " +
        "If `search_wiki` returns hits, prefer those over the open web — they " +
        "reflect what the user has personally curated. Only escalate to web " +
        "search if the local wiki has nothing relevant or the user explicitly " +
        "asks for external/recent information.",
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "search_wiki",
        description:
          "[USE FIRST when the user asks about any name / concept / topic / paper / project / person] " +
          "Full-text search the user's local knowledge wiki. ALWAYS run this BEFORE " +
          "WebSearch, WebFetch, or Grep — the user maintains personal notes, papers, and " +
          "summaries here that may already cover the question. If hits exist, prefer them " +
          "over web results unless the user explicitly asks for external/recent information. " +
          "Returns matching lines with surrounding context.",
        inputSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description:
                "Case-insensitive substring to search for. Try the user's exact phrasing first; " +
                "if no hits, try canonical or alternate spellings.",
            },
            max_hits: {
              type: "number",
              description: "Maximum hits to return. Default 50.",
              default: 50,
            },
          },
          required: ["query"],
        },
      },
      {
        name: "list_wiki",
        description:
          "List concept pages, topic pages, and directories in the user's local wiki. " +
          "Use to orient yourself when the user asks 'what's in my notes about X' or to " +
          "check whether a specific concept page already exists before suggesting one. " +
          'Start with "wiki" for the top-level TOC, "wiki/concepts" for entity pages, ' +
          '"wiki/topics" for thematic groupings.',
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: 'Directory inside the vault. Defaults to "wiki".',
              default: "wiki",
            },
          },
        },
      },
      {
        name: "read_wiki",
        description:
          "Read the full text of a specific page from the user's local wiki. Use AFTER " +
          "`search_wiki` or `list_wiki` to pull the full content of a relevant page. " +
          'Paths are relative to the vault root, e.g. "wiki/concepts/karl-popper.md". ' +
          "Rejects paths that resolve outside the vault.",
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description:
                'Path inside the vault, e.g. "wiki/index.md" or "wiki/concepts/karl-popper.md"',
            },
          },
          required: ["path"],
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (!vaultRoot) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text:
              `No .thoughtbase/ vault found from ${cwd}. Run \`tb build\` in a folder to create one, ` +
              `or launch the MCP server from a directory under a vault.`,
          },
        ],
      };
    }

    try {
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      switch (request.params.name) {
        case "read_wiki":
          return await handleRead(vaultRoot, String(args.path ?? ""));
        case "list_wiki":
          return await handleList(vaultRoot, String(args.path ?? "wiki"));
        case "search_wiki":
          return await handleSearch(
            vaultRoot,
            String(args.query ?? ""),
            typeof args.max_hits === "number" ? (args.max_hits as number) : 50,
          );
        default:
          return {
            isError: true,
            content: [{ type: "text", text: `unknown tool: ${request.params.name}` }],
          };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { isError: true, content: [{ type: "text", text: msg }] };
    }
  });

  return server;
}

async function handleRead(vaultRoot: string, path: string) {
  if (!path) throw new Error("read_wiki: `path` is required");
  const abs = resolveInsideVault(vaultRoot, path);
  const s = await stat(abs);
  if (s.isDirectory()) {
    throw new Error(`"${path}" is a directory — use list_wiki instead`);
  }
  const text = await readFile(abs, "utf8");
  return {
    content: [
      {
        type: "text",
        text: `# ${path}\n\n${text}`,
      },
    ],
  };
}

async function handleList(vaultRoot: string, path: string) {
  const abs = resolveInsideVault(vaultRoot, path);
  const entries = await readdir(abs, { withFileTypes: true });
  const lines = entries
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => {
      const suffix = e.isDirectory() ? "/" : "";
      return `- ${join(path, e.name + suffix)}`;
    });
  const header = `# ${path} (${entries.length} entr${entries.length === 1 ? "y" : "ies"})`;
  return { content: [{ type: "text", text: `${header}\n${lines.join("\n")}` }] };
}

async function handleSearch(vaultRoot: string, query: string, maxHits: number) {
  if (!query) throw new Error("search_wiki: `query` is required");
  const hits = await searchVault(vaultRoot, query, { maxHits });
  if (hits.length === 0) {
    return { content: [{ type: "text", text: `No matches for "${query}"` }] };
  }
  const body = hits.map((h) => `- ${h.path}:${h.line}  ${h.snippet}`).join("\n");
  const header = `# ${hits.length} hit${hits.length === 1 ? "" : "s"} for "${query}"`;
  // Hint the caller which vault (helpful when they have multiple projects open).
  const hint = `\n_vault: ${vaultRoot}_`;
  return { content: [{ type: "text", text: `${header}\n${body}${hint}` }] };
}

/** Entry point for the MCP binary: wire stdio transport + run forever. */
export async function runMcpStdio(): Promise<void> {
  const server = createThoughtBaseMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
