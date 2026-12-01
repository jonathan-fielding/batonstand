import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createLineWriter,
  createLogger,
  exportFileName,
  exportLogs,
  formatLine,
  RotatingFile,
  teeConsole,
} from './index.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'baton-logs-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const memorySink = () => {
  const lines: string[] = []
  return { lines, write: (text: string) => lines.push(text) }
}

describe('RotatingFile', () => {
  it('appends to an existing file', () => {
    const path = join(dir, 'logs', 'main.log')
    const first = new RotatingFile(path)
    first.write('one\n')
    first.close()
    const second = new RotatingFile(path)
    second.write('two\n')
    second.close()
    expect(readFileSync(path, 'utf8')).toBe('one\ntwo\n')
  })

  it('rotates by size and keeps only maxFiles old files', () => {
    const path = join(dir, 'main.log')
    const file = new RotatingFile(path, { maxBytes: 10, maxFiles: 2 })
    for (const n of [1, 2, 3, 4]) file.write(`line ${n}..\n`) // 10 bytes each: one per file
    file.close()
    expect(readdirSync(dir).sort()).toEqual(['main.1.log', 'main.2.log', 'main.log'])
    expect(readFileSync(path, 'utf8')).toBe('line 4..\n')
    expect(readFileSync(join(dir, 'main.1.log'), 'utf8')).toBe('line 3..\n')
    expect(readFileSync(join(dir, 'main.2.log'), 'utf8')).toBe('line 2..\n')
  })

  it('counts what was already in the file towards the limit', () => {
    const path = join(dir, 'main.log')
    writeFileSync(path, '123456789\n')
    const file = new RotatingFile(path, { maxBytes: 15, maxFiles: 1 })
    file.write('abcdefgh\n')
    file.close()
    expect(readFileSync(join(dir, 'main.1.log'), 'utf8')).toBe('123456789\n')
    expect(readFileSync(path, 'utf8')).toBe('abcdefgh\n')
  })
})

describe('formatting', () => {
  it('formats a line with time, level and scope', () => {
    const line = formatLine(
      'warn',
      ['disk %s', 'low', { free: 3 }],
      'git',
      new Date('2026-11-27T09:15:02.481Z'),
    )
    expect(line).toBe('2026-11-27T09:15:02.481Z WARN  [git] disk low { free: 3 }\n')
  })

  it('indents continuation lines so each entry stays recognisable', () => {
    const error = new Error('boom')
    const line = formatLine('error', [error])
    expect(line.split('\n')[1]).toMatch(/^ {4}\s*at /)
  })

  it('nests scopes in child loggers', () => {
    const sink = memorySink()
    createLogger(sink, 'agents').child('claude').info('started')
    expect(sink.lines[0]).toMatch(/INFO {2}\[agents:claude\] started\n$/)
  })

  it('splits a stream into timestamped lines and keeps a partial last line until flushed', () => {
    const sink = memorySink()
    const writer = createLineWriter(sink, 'stdout')
    writer.push('first\nsec')
    writer.push(Buffer.from('ond\nthird'))
    expect(sink.lines.map((l) => l.slice(25))).toEqual(['STDOUT first\n', 'STDOUT second\n'])
    writer.flush()
    expect(sink.lines.at(-1)?.slice(25)).toBe('STDOUT third\n')
  })

  it('tees console output into the sink and restores console', () => {
    const sink = memorySink()
    const original = console.error
    const silence = vi.spyOn(console, 'error').mockImplementation(() => {})
    const restore = teeConsole(sink)
    console.error('[backend] exited (code %d)', 9)
    restore()
    silence.mockRestore()
    expect(sink.lines[0]).toMatch(/ERROR \[backend\] exited \(code 9\)\n$/)
    expect(console.error).toBe(original)
  })
})

describe('exportLogs', () => {
  it('zips every log file and an about.txt', () => {
    for (const name of ['main.log', 'main.1.log', 'backend.log', 'agents.log', 'notes.txt']) {
      writeFileSync(join(dir, name), `${name} contents\n`)
    }
    const zipPath = join(dir, 'out.zip')
    const names = exportLogs({
      logsDir: dir,
      zipPath,
      about: { App: 'Batonstand 0.0.0' },
      now: new Date('2026-11-27T09:15:02Z'),
    })
    expect(names).toEqual(['agents.log', 'backend.log', 'main.1.log', 'main.log'])

    const entries = unzipSync(readFileSync(zipPath))
    expect(Object.keys(entries).sort()).toEqual([
      'about.txt',
      'logs/agents.log',
      'logs/backend.log',
      'logs/main.1.log',
      'logs/main.log',
    ])
    expect(strFromU8(entries['logs/backend.log'] as Uint8Array)).toBe('backend.log contents\n')
    expect(strFromU8(entries['about.txt'] as Uint8Array)).toBe(
      'App: Batonstand 0.0.0\nExported: 2026-11-27T09:15:02.000Z\n',
    )
    expect(existsSync(zipPath)).toBe(true)
  })

  it('names exports by local date and time', () => {
    expect(exportFileName(new Date(2026, 10, 27, 9, 5, 2))).toBe(
      'Batonstand-logs-2026-11-27-090502.zip',
    )
  })
})
