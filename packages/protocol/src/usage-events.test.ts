import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ExtensionManifest, eventPermission, manifestPermissions } from './extensions.ts'
import { modelFamily, USAGE_EVENT_NAMES, UsageEvents } from './usage-events.ts'

interface JsonSchema {
  type?: string
  enum?: unknown[]
  const?: unknown
  pattern?: string
  maxLength?: number
  maximum?: number
  properties?: Record<string, JsonSchema>
  additionalProperties?: unknown
}

describe('usage events', () => {
  it.each(USAGE_EVENT_NAMES)('%s holds nothing free-form, and nothing it doesn’t name', (name) => {
    const schema = z.toJSONSchema(UsageEvents[name]) as JsonSchema
    expect(schema.additionalProperties).toBe(false)
    for (const [key, field] of Object.entries(schema.properties ?? {})) {
      if (field.type === 'string' && !field.enum && field.const === undefined) {
        // A code, a version, or the name of a server the user chose to show.
        expect(['chatKey', 'changeCode', 'version', 'mcpServer'], `${name}.${key}`).toContain(key)
        expect(field.pattern, `${name}.${key}`).toBeDefined()
      } else if (!field.enum) {
        expect(['boolean', 'integer'], `${name}.${key}`).toContain(field.type)
      }
    }
  })

  it('refuses words outside its lists, and extra fields', () => {
    const sent = UsageEvents['usage.ui.used']
    expect(sent.safeParse({ surface: 'find' }).success).toBe(true)
    expect(sent.safeParse({ surface: 'my secret' }).success).toBe(false)
    expect(sent.safeParse({ surface: 'find', text: 'my secret' }).success).toBe(false)
    expect(
      UsageEvents['usage.chat.started'].safeParse({ chatKey: 'abc', model: 'opus' }).success,
    ).toBe(false)
  })

  it('names a model only by its family', () => {
    expect(modelFamily('claude-opus-5-5')).toBe('opus')
    expect(modelFamily(undefined)).toBe('default')
    expect(modelFamily('claude-opus-internal-project')).toBe('other')
  })

  it('are all heard with one permission', () => {
    for (const name of USAGE_EVENT_NAMES) expect(eventPermission(name)).toBe('events:usage')
    expect(eventPermission('session.state')).toBe('events:session.state')
  })

  it('asks again for a table that changes', () => {
    const asked = (type: string) =>
      manifestPermissions(
        ExtensionManifest.parse({
          kind: 'extension',
          main: './host.js',
          contributes: { tables: [{ name: 'raw', columns: [{ name: 'ts', type }] }] },
        }),
      )
    expect(asked('integer')).toEqual(['table:raw:ts integer'])
    expect(asked('text')).not.toEqual(asked('integer'))
  })
})
