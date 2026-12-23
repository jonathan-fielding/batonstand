import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  agentToolShape,
  describePermission,
  ExtensionManifest,
  extensionServerName,
  groupPermissions,
  manifestPermissions,
  networkAllows,
  parseNetworkPattern,
  permissionList,
  requestableOrigin,
} from './extensions.ts'

describe('network patterns', () => {
  it.each([
    'https://api.example.com',
    'https://api.example.com:8443',
    'https://*.atlassian.net',
    'https://*.example.co.uk/',
    'http://localhost:3000',
    'http://127.0.0.1:5000',
  ])('takes %s', (pattern) => {
    expect(parseNetworkPattern(pattern)).toBeDefined()
  })

  it.each([
    '*',
    'https://*',
    'https://*.com',
    'https://*example.com',
    'https://a.*.example.com',
    'http://api.example.com',
    'http://*.localhost',
    'ftp://example.com',
    'https://example.com/path',
    'https://user:word@example.com',
    'example.com',
  ])('refuses %s', (pattern) => {
    expect(parseNetworkPattern(pattern)).toBeUndefined()
  })

  it('covers what it names and no more', () => {
    const patterns = ['https://api.example.com', 'https://*.atlassian.net']
    const allows = (url: string) => networkAllows(patterns, url)
    expect(allows('https://api.example.com/a?b=1')).toBe(true)
    expect(allows('https://API.example.com:443/')).toBe(true)
    expect(allows('https://acme.atlassian.net/rest')).toBe(true)
    expect(allows('https://a.b.atlassian.net')).toBe(true)
    expect(allows('https://atlassian.net')).toBe(false)
    expect(allows('https://evilatlassian.net')).toBe(false)
    expect(allows('https://atlassian.net.evil.com')).toBe(false)
    expect(allows('https://evil.com/?https://api.example.com')).toBe(false)
    expect(allows('https://api.example.com@evil.com')).toBe(false)
    expect(allows('https://user@api.example.com')).toBe(false)
    expect(allows('http://api.example.com')).toBe(false)
    expect(allows('https://api.example.com:8443')).toBe(false)
    expect(allows('https://other.example.com')).toBe(false)
    expect(allows('file:///etc/passwd')).toBe(false)
    expect(networkAllows([], 'https://api.example.com')).toBe(false)
  })
})

describe('an address an extension may ask for', () => {
  it('is the origin of an https address, or of http on this Mac', () => {
    expect(requestableOrigin('https://Jira.Example.com:8443/jira?x=1')).toBe(
      'https://jira.example.com:8443',
    )
    expect(requestableOrigin('http://localhost:8080/x')).toBe('http://localhost:8080')
    for (const no of [
      'http://jira.example.com',
      'file:///etc/passwd',
      'https://me@jira.example.com',
      'https://*.example.com',
      'jira.example.com',
      '',
    ]) {
      expect(requestableOrigin(no), no).toBeUndefined()
    }
  })

  it('is asked for as a permission of its own', () => {
    const parsed = ExtensionManifest.parse({
      kind: 'extension',
      main: './host.js',
      permissions: { chosenAddresses: true },
    })
    expect(permissionList(parsed.permissions)).toEqual(['network.ask'])
    expect(describePermission('network.ask')).toContain('other addresses')
  })
})

describe('an extension’s manifest', () => {
  const manifest = {
    kind: 'extension',
    main: './host.js',
    ui: './ui',
    permissions: { network: ['https://api.example.com'], secrets: true },
    contributes: { pages: [{ id: 'board', title: 'Board' }], sidebar: [{ page: 'board' }] },
  }

  it('fills in what’s left out', () => {
    const parsed = ExtensionManifest.parse({ kind: 'extension', main: 'host.js' })
    expect(parsed.permissions).toEqual({})
    expect(parsed.contributes).toEqual({
      pages: [],
      sidebar: [],
      commands: [],
      settings: {},
      boards: [],
      mentions: [],
      agentTools: [],
      tables: [],
    })
    expect(permissionList(parsed.permissions)).toEqual([])
  })

  it('lists what it asks for', () => {
    const parsed = ExtensionManifest.parse(manifest)
    expect(permissionList(parsed.permissions)).toEqual([
      'network:https://api.example.com',
      'secrets',
    ])
  })

  it('lists what it may do to the app', () => {
    const parsed = ExtensionManifest.parse({
      ...manifest,
      permissions: {
        workspaces: ['read', 'create'],
        sessions: ['send'],
        events: ['pullRequest.merged'],
        workspaceContext: true,
      },
    })
    expect(permissionList(parsed.permissions)).toEqual([
      'workspaces:read',
      'workspaces:create',
      'sessions:send',
      'events:pullRequest.merged',
      'workspaceContext',
    ])
    for (const permission of permissionList(parsed.permissions)) {
      // Each is said in words, not shown as its name.
      expect(describePermission(permission)).not.toBe(permission)
    }
  })

  it('asks to look up what its mention patterns match', () => {
    const parsed = ExtensionManifest.parse({
      ...manifest,
      permissions: { workspaceContext: true },
      contributes: {
        ...manifest.contributes,
        mentions: [{ trigger: '#', provider: 'issues', pattern: '[A-Z]+-\\d+' }],
      },
    })
    expect(manifestPermissions(parsed)).toEqual(['workspaceContext', 'messages:[A-Z]+-\\d+'])
    expect(describePermission('messages:[A-Z]+-\\d+')).toBe(
      'Look up text matching [A-Z]+-\\d+ in the messages you send',
    )
  })

  it.each(['[A-Z', 'a)|(b'])('refuses the mention pattern %s', (pattern) => {
    const change = {
      permissions: { workspaceContext: true },
      contributes: { mentions: [{ trigger: '#', provider: 'issues', pattern }] },
    }
    expect(ExtensionManifest.safeParse({ ...manifest, ...change }).success).toBe(false)
  })

  it('has boards without a ui folder', () => {
    const board = {
      ...manifest,
      ui: undefined,
      contributes: {
        pages: [{ id: 'board', title: 'Board' }],
        boards: [{ id: 'board', provider: 'issues' }],
      },
    }
    expect(ExtensionManifest.safeParse(board).success).toBe(true)
  })

  it.each([
    ['a permission the app doesn’t have', { permissions: { shell: true } }],
    [
      'tools without the permission',
      { contributes: { agentTools: [{ name: 'a', description: 'A' }] } },
    ],
    ['an event there isn’t', { permissions: { events: ['workspace.deleted'] } }],
    [
      'a board with no page of its id',
      { contributes: { boards: [{ id: 'other', provider: 'issues' }] } },
    ],
    [
      'mentions without the permission to write their files',
      { contributes: { mentions: [{ trigger: '#', provider: 'issues' }] } },
    ],
    [
      'a mention that isn’t after #',
      {
        permissions: { workspaceContext: true },
        contributes: { mentions: [{ trigger: '@', provider: 'issues' }] },
      },
    ],
    ['a main outside the package', { main: '../other.js' }],
    ['pages and no ui', { ui: undefined }],
    ['a sidebar page it hasn’t', { contributes: { sidebar: [{ page: 'nowhere' }] } }],
    [
      'two commands of one name',
      {
        contributes: {
          commands: [
            { id: 'go', title: 'Go' },
            { id: 'go', title: 'Again' },
          ],
        },
      },
    ],
    [
      'a default of the wrong type',
      { contributes: { settings: { n: { type: 'number', default: 'one' } } } },
    ],
    ['a page id with a slash', { contributes: { pages: [{ id: 'a/b', title: 'A' }] } }],
  ])('refuses %s', (_what, change) => {
    expect(ExtensionManifest.safeParse({ ...manifest, ...change }).success).toBe(false)
  })
})

describe('agent tools', () => {
  const key = { type: 'string', description: 'A key' }
  const tool = {
    name: 'get_issue',
    description: 'Read a ticket',
    inputSchema: { type: 'object', properties: { key }, required: ['key'] },
    readOnly: true,
  }
  const manifest = (...agentTools: unknown[]) => ({
    kind: 'extension',
    main: './host.js',
    permissions: { agentTools: true },
    contributes: { agentTools },
  })

  it('are each asked for, saying whether one asks before each use', () => {
    const parsed = ExtensionManifest.parse(
      manifest(tool, { name: 'add-note', description: 'Add a note' }),
    )
    const asked = manifestPermissions(parsed)
    expect(asked).toEqual(['agentTool:get_issue:read', 'agentTool:add-note'])
    expect(asked.map(describePermission)).toEqual([
      'Give your agents the tool get_issue, which it says only reads',
      'Give your agents the tool add-note, asking you before each use',
    ])
    expect(parsed.contributes.agentTools[1]).toMatchObject({
      readOnly: false,
      inputSchema: { type: 'object', properties: {}, required: [] },
    })
  })

  it('take what their JSON Schema says', () => {
    const shape = agentToolShape({
      type: 'object',
      properties: { key, count: { type: 'integer', maximum: 3 } },
      required: ['key'],
    })
    const input = z.object(shape)
    expect(input.safeParse({ key: 'AB-1' }).success).toBe(true)
    expect(input.safeParse({}).success).toBe(false)
    expect(input.safeParse({ key: 'AB-1', count: 4 }).success).toBe(false)
    expect(z.toJSONSchema(input)).toMatchObject({
      properties: { key: { description: 'A key' } },
      required: ['key'],
    })
  })

  it.each([
    ['a name with two underscores together', { ...tool, name: 'get__issue' }],
    ['a name too long', { ...tool, name: 'a'.repeat(31) }],
    ['no description', { ...tool, description: ' ' }],
    ['arguments that aren’t an object', { ...tool, inputSchema: { type: 'string' } }],
    [
      'a required argument it doesn’t describe',
      { ...tool, inputSchema: { type: 'object', required: ['key'] } },
    ],
    [
      'a schema that points elsewhere',
      {
        ...tool,
        inputSchema: { type: 'object', properties: { key: { $ref: 'https://example.com/s' } } },
      },
    ],
  ])('are refused with %s', (_what, wrong) => {
    expect(ExtensionManifest.safeParse(manifest(wrong)).success).toBe(false)
  })

  it('are refused twice under one name', () => {
    expect(ExtensionManifest.safeParse(manifest(tool, tool)).success).toBe(false)
  })

  it.each([
    ['@batonstand/jira', 'ext_jira_abcdef'],
    ['@acme/batonstand-issue-tracker-of-acme', 'ext_issue-tracker-of_abcdef'],
    ['My_Tool..x', 'ext_my-tool-x_abcdef'],
    ['@a/___', 'ext_extension_abcdef'],
  ])('are served for %s as %s', (name, server) => {
    expect(extensionServerName(name, 'abcdef123456')).toBe(server)
  })

  it('have names agents can take', () => {
    const server = extensionServerName('a'.repeat(200), 'abcdef123456')
    expect(`mcp__${server}__${'b'.repeat(30)}`.length).toBeLessThanOrEqual(64)
  })
})

describe('permissions, as someone deciding is shown them', () => {
  it('go under headings, with what goes together said once', () => {
    expect(
      groupPermissions([
        'network:https://api.github.com',
        'secrets',
        'workspaces:create',
        'events:pullRequest.opened',
        'events:pullRequest.merged',
        'workspaceContext',
        'claude',
        'github',
        'messages:[A-Z]+-\\d+',
        'agentTool:get_issue:read',
        'agentTool:add_comment',
        'network:https://*.example.com',
      ]),
    ).toEqual([
      {
        title: 'The internet',
        items: ['Connect to https://api.github.com, https://*.example.com'],
      },
      {
        title: 'GitHub',
        items: [
          'Use your GitHub sign-in to read and change whatever it can reach on GitHub, without seeing the sign-in',
        ],
      },
      { title: 'Claude', items: ['Ask Claude questions of its own, using your Claude account'] },
      {
        title: 'Workspaces and chats',
        items: [
          'Create workspaces, and set their agents to work',
          'Hear when a pull request is opened or merged',
          'Add files to your workspaces, in .context/',
        ],
      },
      {
        title: 'Your messages',
        items: ['Look up text matching [A-Z]+-\\d+ in the messages you send'],
      },
      {
        title: 'Tools for your agents',
        items: ['get_issue, which it says only reads', 'add_comment, asking you before each use'],
      },
      { title: 'On this Mac', items: ['Keep secrets of its own, encrypted with your Keychain'] },
    ])
  })

  it('says one of a pair alone, and nothing for none', () => {
    expect(groupPermissions(['events:pullRequest.merged'])).toEqual([
      { title: 'Workspaces and chats', items: ['Hear when a pull request is merged'] },
    ])
    expect(groupPermissions([])).toEqual([])
  })
})

describe('permissions for changes', () => {
  const manifest = (permissions: object) =>
    ExtensionManifest.safeParse({ kind: 'extension', main: './host.mjs', permissions })

  it('are listed with what the extension asked for', () => {
    const parsed = manifest({ changes: ['read', 'create'], events: ['change.status'] })
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(manifestPermissions(parsed.data)).toEqual([
      'changes:read',
      'changes:create',
      'events:change.status',
    ])
    expect(describePermission('changes:update')).toMatch(/notes, tickets and status/)
    expect(groupPermissions(['changes:read', 'events:change.archived'])[0]?.title).toBe(
      'Workspaces and chats',
    )
  })

  it('are needed to hear of a change, and nothing else is', () => {
    expect(manifest({ events: ['change.created'] }).success).toBe(false)
    expect(manifest({ changes: ['create'], events: ['change.created'] }).success).toBe(false)
    expect(manifest({ changes: ['read'], events: ['change.created'] }).success).toBe(true)
    expect(manifest({ events: ['pullRequest.opened'] }).success).toBe(true)
    expect(manifest({ changes: ['everything'] }).success).toBe(false)
  })
})
