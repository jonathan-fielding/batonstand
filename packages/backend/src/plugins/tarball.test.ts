import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { packTarball } from './fake-registry.ts'
import { readTarball } from './tarball.ts'

const read = (entries: Parameters<typeof packTarball>[0]) => readTarball(packTarball(entries))
const paths = (entries: Parameters<typeof packTarball>[0]) => read(entries).map((f) => f.path)

describe('readTarball', () => {
  it('reads a package’s files, without the folder around them', () => {
    const files = read([
      { path: 'package/', type: '5' },
      { path: 'package/package.json', data: '{}' },
      { path: 'package/themes/dark.json', data: 'x'.repeat(1000) },
    ])
    expect(files.map((f) => [f.path, f.data.length])).toEqual([
      ['package.json', 2],
      ['themes/dark.json', 1000],
    ])
  })

  it('takes a long path from the header before it', () => {
    const long = `package/${'deep/'.repeat(30)}file.json`
    const record = ` path=${long}\n`
    const pax = `${record.length + 3}${record}`
    expect(
      paths([
        { path: 'x', type: 'x', data: pax },
        { path: 'package/short', data: '' },
      ]),
    ).toEqual([long.slice('package/'.length)])
    expect(
      paths([{ path: '././@LongLink', type: 'L', data: `${long}\0` }, { path: 'package/short' }]),
    ).toEqual([long.slice('package/'.length)])
  })

  it('refuses paths that lead outside the package', () => {
    for (const path of ['package/../../escape', '/etc/passwd', 'package/a\\..\\b', 'alone']) {
      expect(() => read([{ path }]), path).toThrow(/unsafe path/)
    }
  })

  it('refuses links and devices', () => {
    for (const type of ['1', '2', '3', '6']) {
      expect(() => read([{ path: 'package/link', type }])).toThrow(/isn’t a plain file/)
    }
  })

  it('refuses two files the Mac would take for one', () => {
    expect(() => read([{ path: 'package/a.json' }, { path: 'package/A.json' }])).toThrow(
      /two files/,
    )
  })

  it('refuses what isn’t a whole tarball', () => {
    expect(() => readTarball(Buffer.from('not gzip'))).toThrow(/gzipped tarball/)
    expect(() => readTarball(gzipSync(Buffer.alloc(512, 1)))).toThrow(/damaged/)
    const whole = packTarball([{ path: 'package/a', data: 'x'.repeat(2000) }])
    const unzipped = gunzipSync(whole)
    expect(() => readTarball(gzipSync(unzipped.subarray(0, 1024)))).toThrow(/cut short/)
  })

  it('refuses a package that unpacks to more than it may', () => {
    expect(() => readTarball(gzipSync(Buffer.alloc(60 * 1024 * 1024)))).toThrow(/too large/)
  })
})
