#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ErrorCode,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

// Keep stdout clean for MCP JSON only. Route any console.log to stderr.
if (!process.env.MCP_DEBUG_STDOUT) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  console.log = (...args: any[]) => console.error(...args);
}
// Silence common debug envs that could cause libraries to log to stdout
process.env.DEBUG = process.env.MCP_DEBUG_STDOUT ? process.env.DEBUG : "";

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_BASE_URL =
  process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
const DEFAULT_MODEL = process.env.DEFAULT_MODEL || "gpt-5";

function ensureApiKey(): void {
  if (!OPENAI_API_KEY) {
    console.error(
      "Error: OPENAI_API_KEY is not set. Provide it via the MCP server env configuration."
    );
    process.exit(1);
  }
}

const ReasoningEffortEnum = z.enum(["minimal", "low", "medium", "high"]);
const VerbosityEnum = z.enum(["low", "medium", "high"]);
const ModelEnum = z.enum(["gpt-5", "gpt-5-mini", "gpt-5-nano"]);

const GPT5GenerateSchema = z.object({
  prompt: z.string().min(1).describe("The input prompt for GPT-5"),
  model: ModelEnum.optional().describe("Model variant: gpt-5[-mini|-nano]"),
  instructions: z
    .string()
    .optional()
    .describe("Optional system instructions added as a system message"),
  reasoning_effort: ReasoningEffortEnum.optional().describe(
    "Reasoning effort level"
  ),
  verbosity: VerbosityEnum.optional().describe("Text verbosity level"),
  max_output_tokens: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Max output tokens to generate (optional; omitted unless provided)"
    ),
  // no sampling parameters (temperature/top_p): unsupported by GPT-5
  raw: z
    .boolean()
    .optional()
    .describe("Return raw OpenAI response as pretty JSON text"),
});

const MessageSchema = z.object({
  role: z
    .enum(["user", "assistant", "system", "developer"]) // developer mapped to system
    .describe("Message role"),
  content: z.string().describe("Message content"),
});

const GPT5MessagesSchema = z.object({
  messages: z
    .array(MessageSchema)
    .min(1)
    .describe("Array of conversation messages"),
  model: ModelEnum.optional().describe("Model variant: gpt-5[-mini|-nano]"),
  instructions: z
    .string()
    .optional()
    .describe("Optional system instructions added as a system message"),
  reasoning_effort: ReasoningEffortEnum.optional().describe(
    "Reasoning effort level"
  ),
  verbosity: VerbosityEnum.optional().describe("Text verbosity level"),
  max_output_tokens: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Max output tokens to generate (optional; omitted unless provided)"
    ),
  raw: z
    .boolean()
    .optional()
    .describe("Return raw OpenAI response as pretty JSON text"),
});

// Types derived from Zod
export type GPT5GenerateArgs = z.infer<typeof GPT5GenerateSchema>;
export type Message = z.infer<typeof MessageSchema>;
export type GPT5MessagesArgs = z.infer<typeof GPT5MessagesSchema>;

function normalizeModel(model?: string): string {
  const m = model || DEFAULT_MODEL;
  if (m.startsWith("openai/")) return m.replace(/^openai\//, "");
  return m; // fallback
}

// Removed deprecated Chat Completions role mapping; Responses API supports developer role natively.

function toResponsesMessageRole(
  role: Message["role"]
): "user" | "assistant" | "system" | "developer" {
  // Responses API supports the "developer" role natively
  return role as "user" | "assistant" | "system" | "developer";
}

function cleanUndefined<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined)
  ) as T;
}

interface OpenAIResponsesResponse {
  id?: string;
  output?: Array<{
    type?: string;
    role?: string;
    content?: Array<{ type?: string; text?: string }>;
  }>;
  output_text?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    output_tokens_details?: { reasoning_tokens?: number };
  };
  incomplete_details?: { reason?: string };
  error?: { message?: string; type?: string };
  message?: string;
}

async function callOpenAIResponses(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: Record<string, any>
): Promise<OpenAIResponsesResponse> {
  ensureApiKey();
  const url = `${OPENAI_BASE_URL.replace(/\/$/, "")}/responses`;
  const headers = cleanUndefined({
    Authorization: `Bearer ${OPENAI_API_KEY}`,
    "Content-Type": "application/json",
  });

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  let data: OpenAIResponsesResponse | undefined;
  const text = await res.text();
  try {
    data = text ? (JSON.parse(text) as OpenAIResponsesResponse) : {};
  } catch (e) {
    data = { error: { message: text || "Non-JSON response" } } as any;
  }

  if (!res.ok) {
    const msg =
      (data as any)?.error?.message ||
      (data as any)?.message ||
      `HTTP ${res.status}`;
    const code = (data as any)?.error?.type || String(res.status);
    throw new McpError(
      ErrorCode.InternalError,
      `OpenAI error (${code}): ${msg}`
    );
  }
  return data as OpenAIResponsesResponse;
}

function extractTextFromResponse(data: OpenAIResponsesResponse): string {
  if (typeof data?.output_text === "string" && data.output_text.length > 0) {
    return data.output_text;
  }
  const outputs = data?.output;
  if (!Array.isArray(outputs)) return "";
  const parts: string[] = [];
  for (const item of outputs) {
    if (item?.type === "message" && Array.isArray(item.content)) {
      for (const c of item.content) {
        if (typeof c?.text === "string") parts.push(c.text);
      }
    }
  }
  return parts.join("");
}

// no sampling fallback: sampling params are not supported by GPT-5

async function main(): Promise<void> {
  ensureApiKey();

  const server = new Server(
    { name: "openai-gpt5", version: "0.3.2" },
    {
      capabilities: { tools: {} },
    }
  );

  server.onerror = (err) => {
    console.error("MCP Server Error:", err);
  };

  process.on("SIGINT", async () => {
    await server.close();
    process.exit(0);
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: [
        {
          name: "gpt5_generate",
          description:
            "Generate text with GPT-5 via OpenAI using a single prompt",
          inputSchema: {
            type: "object",
            properties: {
              prompt: {
                type: "string",
                description: "The input prompt for GPT-5",
              },
              model: {
                type: "string",
                enum: ["gpt-5", "gpt-5-mini", "gpt-5-nano"],
              },
              instructions: {
                type: "string",
                description: "Optional system instructions",
              },
              reasoning_effort: {
                type: "string",
                enum: ["minimal", "low", "medium", "high"],
              },
              verbosity: { type: "string", enum: ["low", "medium", "high"] },
              max_output_tokens: { type: "integer", minimum: 1 },
              raw: { type: "boolean" },
          },
          required: ["prompt"],
          additionalProperties: false,
        },
      },
      {
        name: "gpt5_messages",
        description:
          "Generate text with GPT-5 via OpenAI using structured messages",
        inputSchema: {
          type: "object",
          properties: {
            messages: {
              type: "array",
              minItems: 1,
              items: {
                type: "object",
                properties: {
                  role: {
                    type: "string",
                    enum: ["user", "assistant", "system", "developer"],
                  },
                  content: { type: "string" },
                },
                required: ["role", "content"],
                additionalProperties: false,
              },
            },
            model: {
              type: "string",
              enum: ["gpt-5", "gpt-5-mini", "gpt-5-nano"],
            },
            instructions: {
              type: "string",
              description: "Optional system instructions",
            },
            reasoning_effort: {
              type: "string",
              enum: ["minimal", "low", "medium", "high"],
            },
            verbosity: { type: "string", enum: ["low", "medium", "high"] },
            max_output_tokens: { type: "integer", minimum: 1 },
            raw: { type: "boolean" },
          },
          required: ["messages"],
          additionalProperties: false,
        },
      },
      ],
    } as const;
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      switch (request.params.name) {
        case "gpt5_generate": {
          const rawArgs: any = request.params.arguments ?? {};
          if ("max_tokens" in rawArgs || "max_completion_tokens" in rawArgs) {
            throw new McpError(
              ErrorCode.InvalidParams,
              "Use Responses API parameter max_output_tokens (not max_tokens or max_completion_tokens)."
            );
          }
          if ("temperature" in rawArgs || "top_p" in rawArgs) {
            throw new McpError(
              ErrorCode.InvalidParams,
              "Parameters 'temperature' and 'top_p' are not supported for GPT-5. Remove them."
            );
          }
          const args = GPT5GenerateSchema.parse(
            request.params.arguments
          ) as GPT5GenerateArgs;
          const model = normalizeModel(args.model || DEFAULT_MODEL);

          const input = [
            {
              type: "message",
              role: toResponsesMessageRole("user"),
              content: args.prompt,
            },
          ];

          const effectiveReasoning = args.reasoning_effort ?? "medium";
          const effectiveVerbosity = args.verbosity ?? "low";

          const body = cleanUndefined({
            model,
            instructions: args.instructions,
            input,
            reasoning: { effort: effectiveReasoning },
            text: { verbosity: effectiveVerbosity },
            max_output_tokens: args.max_output_tokens,
          });

          const data = await callOpenAIResponses(body);

          if (args.raw) {
            return {
              content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            } as const;
          }

          let out = extractTextFromResponse(data);
          const u = (data as any)?.usage;
          if (u) {
            const reasoning = u?.output_tokens_details?.reasoning_tokens;
            out += `\n\n**Usage:** input ${u.input_tokens ?? "?"}, output ${
              u.output_tokens ?? "?"
            }${
              typeof reasoning === "number" ? ` (reasoning ${reasoning})` : ""
            }, total ${u.total_tokens ?? "?"}`;
          }
          const inc = (data as any)?.incomplete_details?.reason;
          if (inc) {
            out += `\n**Incomplete:** reason=${inc}`;
          }
          return { content: [{ type: "text", text: out }] } as const;
        }
        case "gpt5_messages": {
          const rawArgs: any = request.params.arguments ?? {};
          if ("max_tokens" in rawArgs || "max_completion_tokens" in rawArgs) {
            throw new McpError(
              ErrorCode.InvalidParams,
              "Use Responses API parameter max_output_tokens (not max_tokens or max_completion_tokens)."
            );
          }
          if ("temperature" in rawArgs || "top_p" in rawArgs) {
            throw new McpError(
              ErrorCode.InvalidParams,
              "Parameters 'temperature' and 'top_p' are not supported for GPT-5. Remove them."
            );
          }
          const args = GPT5MessagesSchema.parse(
            request.params.arguments
          ) as GPT5MessagesArgs;
          const model = normalizeModel(args.model || DEFAULT_MODEL);

          const input = args.messages.map((m) => ({
            type: "message",
            role: toResponsesMessageRole(m.role),
            content: m.content,
          }));

          const effectiveReasoning = args.reasoning_effort ?? "medium";
          const effectiveVerbosity = args.verbosity ?? "low";

          const body = cleanUndefined({
            model,
            instructions: args.instructions,
            input,
            reasoning: { effort: effectiveReasoning },
            text: { verbosity: effectiveVerbosity },
            max_output_tokens: args.max_output_tokens,
          });

          const data = await callOpenAIResponses(body);

          if (args.raw) {
            return {
              content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            } as const;
          }

          let out = extractTextFromResponse(data);
          const u = (data as any)?.usage;
          if (u) {
            const reasoning = u?.output_tokens_details?.reasoning_tokens;
            out += `\n\n**Usage:** input ${u.input_tokens ?? "?"}, output ${
              u.output_tokens ?? "?"
            }${
              typeof reasoning === "number" ? ` (reasoning ${reasoning})` : ""
            }, total ${u.total_tokens ?? "?"}`;
          }
          const inc = (data as any)?.incomplete_details?.reason;
          if (inc) {
            out += `\n**Incomplete:** reason=${inc}`;
          }
          return { content: [{ type: "text", text: out }] } as const;
        }
        default:
          throw new McpError(
            ErrorCode.MethodNotFound,
            `Unknown tool: ${request.params.name}`
          );
      }
    } catch (err) {
      console.error("Tool call error:", err);
      return {
        content: [
          {
            type: "text",
            text: `Error: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true as const,
      } as const;
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal server error:", err);
  process.exit(1);
});
