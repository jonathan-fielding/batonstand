import { createSdkMcpServer, type McpServerConfig, tool } from '@anthropic-ai/claude-agent-sdk'
import type { z } from 'zod'

/** What a tool answers: text, and for some, pictures. */
export type ToolAnswer =
  | string
  | { text: string; images?: readonly { data: string; mimeType: string }[] }

/** A tool for `toolServer`: its input's shape and what it answers. */
export interface ServerTool {
  name: string
  description: string
  input: z.ZodRawShape
  /** Only reads: Claude may call it alongside others. */
  readOnly?: boolean
  run(input: Record<string, unknown>): Promise<ToolAnswer>
}

const served = new WeakMap<object, readonly ServerTool[]>()

/** The tools a `toolServer` was made with, for the replayed sessions of tests. */
export const serverTools = (server: McpServerConfig): readonly ServerTool[] =>
  served.get(server) ?? []

/** A tool's answer as an MCP result's content. A tool that throws answers with why. */
export async function toolContent(definition: ServerTool, input: Record<string, unknown>) {
  try {
    const answer = await definition.run(input)
    const { text, images = [] } = typeof answer === 'string' ? { text: answer } : answer
    return {
      content: [
        { type: 'text' as const, text },
        ...images.map((image) => ({ type: 'image' as const, ...image })),
      ],
    }
  } catch (error) {
    return {
      content: [{ type: 'text' as const, text: (error as Error).message }],
      isError: true,
    }
  }
}

/**
 * An MCP server that runs in this process, for a session's `mcpServers`. A
 * tool that throws answers with the error's message, marked as an error, so the agent can try
 * again differently.
 */
export function toolServer(name: string, tools: readonly ServerTool[]): McpServerConfig {
  const server = createSdkMcpServer({
    name,
    version: '1.0.0',
    tools: tools.map((definition) =>
      tool(
        definition.name,
        definition.description,
        definition.input,
        (args) => toolContent(definition, args as Record<string, unknown>),
        {
          annotations: {
            readOnlyHint: definition.readOnly ?? false,
            ...(definition.readOnly && { idempotentHint: true }),
          },
          alwaysLoad: true,
        },
      ),
    ),
  })
  served.set(server, tools)
  return server
}
