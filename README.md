# OpenAI GPT-5 MCP Server (Stdio, TypeScript/ESM)

A local MCP server that calls GPT‑5 via the OpenAI API. It exposes two tools over stdio and is compatible with Windsurf and Claude Code MCP clients.

- Tools:
  - `gpt5_generate` — prompt-based generation
  - `gpt5_messages` — conversation-based generation

## Requirements

- Node.js >= 18 (uses global `fetch`)
- An OpenAI API key

## Install

```bash
npm install
```

## Environment configuration (MCP config only)

This server reads credentials strictly from the MCP server configuration environment. It does not load a project `.env` file.

Set env variables in your MCP client config JSON. For Windsurf (`~/.codeium/windsurf/mcp_config.json`):

```json
"openai-gpt5": {
  "command": "node",
  "args": [
    "/Users/geerbox/Documents/alphabot_fuckery/aweb2/automation/openai-gpt5-mcp/dist/server.js"
  ],
  "env": {
    "OPENAI_API_KEY": "sk-...",
    "OPENAI_BASE_URL": "https://api.openai.com/v1"
  }
}
```

Notes:

- The server no longer uses dotenv; credentials must be provided via the MCP config `env` block.
- Omitting `cwd` is fine since no `.env` file is read.

## Build and run

```bash
npm run build
npm start
```

- `npm run build` compiles TypeScript to `dist/`.
- `npm start` runs the built server (`node dist/server.js`).

## Run with Inspector (optional)

```bash
npm run inspect      # uses built server (node dist/server.js)
npm run inspect:dev  # runs TS directly with tsx for quick iteration
```

## Tool schemas (inputs)

`gpt5_generate` arguments:

```json
{
  "prompt": "string (required)",
  "model": "gpt-5 | gpt-5-mini | gpt-5-nano",
  "instructions": "string",
  "reasoning_effort": "minimal | low | medium | high",
  "verbosity": "low | medium | high",
  "max_output_tokens": 123,
  "raw": false
}
```

`gpt5_messages` arguments:

```json
{
  "messages": [
    { "role": "user | assistant | system | developer", "content": "string" }
  ],
  "model": "gpt-5 | gpt-5-mini | gpt-5-nano",
  "instructions": "string",
  "reasoning_effort": "minimal | low | medium | high",
  "verbosity": "low | medium | high",
  "max_output_tokens": 123,
  "raw": false
}
```

Notes:

- Uses the OpenAI Responses API (`POST /v1/responses`).
- The `developer` role is supported natively by the Responses API.
- `instructions` sets the system/developer message at the top level. You can also provide `role: "system"` or `role: "developer"` in `messages`.
- `reasoning_effort` maps to `reasoning.effort` and `verbosity` maps to `text.verbosity` in the Responses API.
- Defaults (if omitted): `reasoning_effort` = `medium`, `verbosity` = `low`.
- `max_output_tokens` is optional. The server omits it unless you provide it. Use `max_output_tokens` (not `max_tokens` or `max_completion_tokens`). If a response is truncated or you see `incomplete_details.reason`, add or increase `max_output_tokens`.
 - Sampling parameters `temperature` and `top_p` are not supported for GPT-5 via the Responses API and are explicitly rejected by this server with an InvalidParams error. Remove them from tool calls.

Example with roles (Responses API):

```json
{
  "messages": [
    {
      "role": "developer",
      "content": "Be concise. Prefer modern TypeScript patterns."
    },
    {
      "role": "user",
      "content": "Write a function that deep-copies a plain object in TypeScript."
    }
  ],
  "instructions": "You are a precise, terse coding assistant.",
  "model": "gpt-5-mini"
}
```

## Example calls

`gpt5_generate`:

```json
{
  "prompt": "Say hello",
  "model": "gpt-5",
  "instructions": "You are a helpful system."
}
```

With an explicit token cap and overrides:

```json
{
  "prompt": "Generate a full Express.js CRUD example with TypeScript.",
  "model": "gpt-5",
  "instructions": "Be idiomatic and concise.",
  "reasoning_effort": "medium",
  "verbosity": "medium",
  "max_output_tokens": 2048
}
```

`gpt5_messages`:

```json
{
  "messages": [{ "role": "user", "content": "Summarize MCP in one line." }],
  "model": "gpt-5-nano",
  "instructions": "Be concise."
}
```

With an explicit token cap and overrides:

```json
{
  "messages": [
    { "role": "developer", "content": "Be concise and avoid extra prose." },
    {
      "role": "user",
      "content": "Refactor this function to be more readable: function f(a){return a.map(x=>x+1)}"
    }
  ],
  "model": "gpt-5-nano",
  "reasoning_effort": "medium",
  "verbosity": "medium",
  "max_output_tokens": 1200
}
```

## Troubleshooting

- "OPENAI_API_KEY is not set": ensure it is present in the MCP config `env` for this server entry.
- Wrapper noise breaking MCP stdout: prefer running the built artifact with `node dist/server.js`.

## Implementation details

- Language: TypeScript, ESM
- Transport: stdio via `@modelcontextprotocol/sdk`
- Endpoint: `POST /v1/responses`
- Non-streaming responses; usage tokens are appended to the text output when available
- Logging: stdout reserved for MCP JSON; logs go to stderr
