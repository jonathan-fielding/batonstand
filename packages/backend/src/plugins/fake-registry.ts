import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'

/** A stand-in for the npm registry on this Mac, for tests: nothing real is published. */

const BLOCK = 512

export interface TarEntry {
  /** As written in the tarball: `package/package.json`. */
  path: string
  data?: string | Buffer
  /** A tar type flag; a plain file without one. */
  type?: string
}

/** A tar header and its data. */
function tarEntry({ path, data = '', type = '0' }: TarEntry): Buffer {
  const body = Buffer.from(data)
  const header = Buffer.alloc(BLOCK)
  const field = (value: string, at: number, length: number) => header.write(value, at, length)
  const octal = (value: number, at: number, length: number) =>
    field(`${value.toString(8).padStart(length - 1, '0')}\0`, at, length)
  field(path, 0, 100)
  octal(0o644, 100, 8)
  octal(0, 108, 8)
  octal(0, 116, 8)
  octal(body.length, 124, 12)
  octal(0, 136, 12)
  field('        ', 148, 8)
  field(type, 156, 1)
  field('ustar\0', 257, 6)
  field('00', 263, 2)
  octal(
    header.reduce((sum, byte) => sum + byte, 0),
    148,
    7,
  )
  return Buffer.concat([header, body, Buffer.alloc((BLOCK - (body.length % BLOCK)) % BLOCK)])
}

export const packTarball = (entries: readonly TarEntry[]): Buffer =>
  gzipSync(Buffer.concat([...entries.map(tarEntry), Buffer.alloc(BLOCK * 2)]))

export interface Published {
  manifest: Record<string, unknown> & { name: string; version: string }
  /** The package's files besides package.json: path → contents (objects become JSON). */
  files?: Record<string, unknown>
  publisher?: string
  /** What the attestations address answers; none without it. */
  attestations?: unknown
  deprecated?: string
  /** Serve different bytes from those the checksum is of. */
  tamper?: boolean
  /** Leave out the registry's signature. */
  unsigned?: boolean
  /** Serve a changed tarball with a checksum to match, as a mirror could; the signature stays. */
  rewritten?: boolean
}

interface Release extends Published {
  tarball: Buffer
}

/** The same bytes with one changed. */
function changed(tarball: Buffer): Buffer {
  const copy = Buffer.from(tarball)
  copy[copy.length - 1] = (copy[copy.length - 1] ?? 0) ^ 1
  return copy
}

export async function createFakeRegistry({ keys = true }: { keys?: boolean } = {}) {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const keyid = 'SHA256:fake-registry-key'
  const packages = new Map<string, Map<string, Release>>()
  const latest = new Map<string, string>()
  /** The paths asked for, in order. */
  const requests: string[] = []
  let url = ''

  const add = (name: string, version: string, release: Release) => {
    const versions = packages.get(name) ?? new Map<string, Release>()
    packages.set(name, versions.set(version, release))
    latest.set(name, version)
  }

  const document = ({
    manifest,
    publisher,
    attestations,
    deprecated,
    tarball,
    unsigned,
    rewritten,
  }: Release) => {
    const { name, version } = manifest
    const sum = (bytes: Buffer) => `sha512-${createHash('sha512').update(bytes).digest('base64')}`
    const integrity = sum(tarball)
    const served = rewritten ? changed(tarball) : tarball
    return {
      ...manifest,
      deprecated,
      _npmUser: { name: publisher ?? 'someone' },
      dist: {
        tarball: `${url}/tarballs/${name}/${version}.tgz`,
        integrity: sum(served),
        signatures: unsigned
          ? undefined
          : [
              {
                keyid,
                sig: sign(
                  'sha256',
                  Buffer.from(`${name}@${version}:${integrity}`),
                  pair.privateKey,
                ).toString('base64'),
              },
            ],
        attestations: attestations
          ? {
              url: `${url}/-/npm/v1/attestations/${name}@${version}`,
              provenance: { predicateType: 'https://slsa.dev/provenance/v1' },
            }
          : undefined,
      },
    }
  }

  const answer = (path: string, query: URLSearchParams): unknown => {
    if (path === '-/v1/search') {
      const words = (query.get('text') ?? '').split(' ').filter((w) => !w.startsWith('keywords:'))
      const found = [...latest].filter(([name]) => words.every((word) => name.includes(word)))
      return {
        objects: found.map(([name, version]) => ({
          package: { name, version },
          downloads: { weekly: 1234 },
        })),
      }
    }
    const attested = /^-\/npm\/v1\/attestations\/(.+)@([^@]+)$/.exec(path)
    if (attested) return packages.get(attested[1] ?? '')?.get(attested[2] ?? '')?.attestations
    const tarball = /^tarballs\/(.+)\/([^/]+)\.tgz$/.exec(path)
    if (tarball) {
      const release = packages.get(tarball[1] ?? '')?.get(tarball[2] ?? '')
      if (!release) return undefined
      return release.tamper || release.rewritten ? changed(release.tarball) : release.tarball
    }
    if (path === '-/npm/v1/keys') {
      if (!keys) return undefined
      return {
        keys: [
          {
            keyid,
            keytype: 'ecdsa-sha2-nistp256',
            scheme: 'ecdsa-sha2-nistp256',
            key: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
            expires: null,
          },
        ],
      }
    }
    if (packages.has(path)) {
      const versions = packages.get(path) ?? new Map<string, Release>()
      return {
        name: path,
        versions: Object.fromEntries([...versions].map(([v, r]) => [v, document(r)])),
      }
    }
    const at = path.lastIndexOf('/')
    const name = path.slice(0, at)
    const wanted = path.slice(at + 1)
    const release = packages.get(name)?.get(wanted === 'latest' ? (latest.get(name) ?? '') : wanted)
    return release && document(release)
  }

  const server = createServer((request, response) => {
    const asked = new URL(request.url ?? '/', 'http://localhost')
    const path = decodeURIComponent(asked.pathname.slice(1))
    requests.push(path)
    const found = answer(path, asked.searchParams)
    if (found === undefined) {
      response.writeHead(404).end('{}')
    } else if (Buffer.isBuffer(found)) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(found)
    } else {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(found))
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  return {
    url,
    requests,
    /** Publishes a version and makes it the latest. */
    publish(release: Published) {
      const { name, version } = release.manifest
      const files = Object.entries(release.files ?? {}).map(([path, value]) => ({
        path: `package/${path}`,
        data: typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value),
      }))
      add(name, version, {
        ...release,
        tarball: packTarball([
          {
            path: 'package/package.json',
            data: JSON.stringify(release.manifest),
          },
          ...files,
        ]),
      })
    },
    /** Publishes a tarball that's already packed, as `npm pack` makes one. */
    publishTarball(manifest: Published['manifest'], tarball: Buffer) {
      add(manifest.name, manifest.version, { manifest, tarball })
    },
    unpublish(name: string) {
      packages.delete(name)
      latest.delete(name)
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

/** A theme package to publish: one dark theme in the given background colour. */
export function themePackage(
  name: string,
  version: string,
  {
    label = name,
    bg = '#102030',
    manifest = {},
  }: {
    label?: string
    bg?: string
    manifest?: Record<string, unknown>
  } = {},
): Published {
  return {
    manifest: {
      name,
      version,
      description: `${label}, a theme`,
      keywords: ['batonstand-plugin'],
      engines: { batonstand: '^1.0.0' },
      repository: 'github:acme/themes',
      batonstand: {
        kind: 'theme',
        themes: [{ id: 'one', label, appearance: 'dark', tokens: './one.json' }],
      },
      ...manifest,
    },
    files: { 'one.json': { ui: { bg } } },
  }
}

/** An extension package to publish, with the module and pages given. */
export function extensionPackage(
  name: string,
  version: string,
  {
    main,
    pages = {},
    permissions = {},
    contributes = {},
    activationEvents = [],
    manifest = {},
  }: {
    /** The source of `host.mjs`. */
    main: string
    /** The files of `ui/`: name → contents. */
    pages?: Record<string, string>
    permissions?: Record<string, unknown>
    contributes?: Record<string, unknown>
    activationEvents?: string[]
    manifest?: Record<string, unknown>
  },
): Published {
  const ui = Object.entries(pages).map(([path, contents]) => [`ui/${path}`, contents])
  return {
    manifest: {
      name,
      version,
      description: `${name}, an extension`,
      keywords: ['batonstand-plugin'],
      engines: { batonstand: '^1.0.0' },
      repository: 'github:acme/extensions',
      batonstand: {
        kind: 'extension',
        main: './host.mjs',
        ...(ui.length > 0 ? { ui: './ui' } : {}),
        activationEvents,
        permissions,
        contributes,
      },
      ...manifest,
    },
    files: { 'host.mjs': main, ...Object.fromEntries(ui) },
  }
}
