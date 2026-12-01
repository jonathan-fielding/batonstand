import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SecretStatus } from '@batonstand/protocol'

/** The part of Electron's `safeStorage` the store uses, so tests can supply their own. */
export interface Encryptor {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

interface SecretsFile {
  version: 1
  /** Key → base64 ciphertext from the encryptor. */
  entries: Record<string, string>
}

/**
 * Secrets encrypted with `safeStorage` (its key lives in the macOS Keychain) and kept in their
 * own file, readable only by the user. Never in the database, never in plain text.
 */
export class SecretStore {
  readonly #path: string
  readonly #encryptor: Encryptor
  #file: SecretsFile | undefined

  constructor(path: string, encryptor: Encryptor) {
    this.#path = path
    this.#encryptor = encryptor
  }

  get(key: string): string | undefined {
    const encrypted = this.#load().entries[key]
    if (encrypted === undefined) return undefined
    return this.#encryptor.decryptString(Buffer.from(encrypted, 'base64'))
  }

  set(key: string, value: string): void {
    this.#requireEncryption()
    const file = this.#load()
    const entries = {
      ...file.entries,
      [key]: this.#encryptor.encryptString(value).toString('base64'),
    }
    this.#save({ ...file, entries })
  }

  delete(key: string): void {
    const file = this.#load()
    if (!(key in file.entries)) return
    const { [key]: _removed, ...entries } = file.entries
    this.#save({ ...file, entries })
  }

  status(key: string): SecretStatus {
    if (this.#load().entries[key] === undefined) return 'unset'
    try {
      this.get(key)
      return 'set'
    } catch {
      return 'unreadable'
    }
  }

  #requireEncryption(): void {
    if (!this.#encryptor.isEncryptionAvailable()) {
      throw new Error('Secure storage is not available, so the secret was not saved')
    }
  }

  #load(): SecretsFile {
    if (this.#file) return this.#file
    if (!existsSync(this.#path)) {
      this.#file = { version: 1, entries: {} }
      return this.#file
    }
    const parsed = JSON.parse(readFileSync(this.#path, 'utf8')) as SecretsFile
    if (parsed.version !== 1 || typeof parsed.entries !== 'object' || parsed.entries === null) {
      throw new Error(`Unrecognised secrets file: ${this.#path}`)
    }
    this.#file = parsed
    return parsed
  }

  /** Writes a temporary file and renames it over the old one, so a crash never leaves half a file. */
  #save(file: SecretsFile): void {
    mkdirSync(dirname(this.#path), { recursive: true })
    const temporary = `${this.#path}.${process.pid}.tmp`
    writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 })
    renameSync(temporary, this.#path)
    this.#file = file
  }
}
