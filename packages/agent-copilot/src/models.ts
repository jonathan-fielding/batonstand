import { AcpConnection, type Connect, MethodNotFound, spawnTransport } from './acp.ts'

export interface CopilotModel {
  id: string
  /** The name, with what it costs, as Copilot says (`1x`, `0.33x`). */
  label: string
}

interface ModelList {
  models?: {
    availableModels?: {
      modelId: string
      name?: string
      _meta?: { copilotUsage?: string }
    }[]
  }
}

/**
 * The models the user's Copilot account offers, asked of a short-lived `copilot --acp` (they
 * differ by plan and organisation). Rejects when Copilot isn't installed or signed in.
 */
export async function copilotModels({
  executablePath,
  env,
  cwd,
  connect,
  timeoutMs = 20_000,
}: {
  executablePath?: string
  env?: Record<string, string>
  cwd: string
  connect?: Connect
  timeoutMs?: number
}): Promise<CopilotModel[]> {
  const conn = new AcpConnection(
    connect ?? spawnTransport(executablePath ?? 'copilot', ['--acp', '--stdio'], { cwd, env }),
    {
      notification: () => {},
      request: async (method) => {
        throw new MethodNotFound(method)
      },
      exit: () => {},
    },
  )
  const timer = setTimeout(() => conn.close(), timeoutMs)
  try {
    await conn.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
    const session = await conn.request<ModelList>('session/new', { cwd, mcpServers: [] })
    return (session.models?.availableModels ?? []).map((model) => ({
      id: model.modelId,
      label: model.name
        ? `${model.name}${model._meta?.copilotUsage ? ` (${model._meta.copilotUsage})` : ''}`
        : model.modelId,
    }))
  } finally {
    clearTimeout(timer)
    conn.close()
  }
}
