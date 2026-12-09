import { createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'
import { refused } from './refused.ts'

/**
 * npm's registry signatures: the registry signs `name@version:integrity` with a key it
 * publishes at `/-/npm/v1/keys`, so a mirror that changes a package and its checksum
 * together can't pass it off as the registry's.
 */

export const RegistryKeys = z.object({
  keys: z.array(
    z.looseObject({
      keyid: z.string(),
      key: z.string(),
      expires: z.string().nullable().optional(),
    }),
  ),
})
export type RegistryKeys = z.infer<typeof RegistryKeys>['keys']

export const Signatures = z.array(z.looseObject({ keyid: z.string(), sig: z.string() }))

/** Throws unless one of the version's signatures was made by one of the registry's keys. */
export function checkSignature(
  subject: { name: string; version: string; integrity: string },
  signatures: unknown,
  keys: RegistryKeys,
  now = new Date(),
): void {
  const parsed = Signatures.safeParse(signatures)
  if (!parsed.success || parsed.data.length === 0) {
    throw refused('The registry hasn’t signed it, so it can’t be trusted to be what was published.')
  }
  const message = Buffer.from(`${subject.name}@${subject.version}:${subject.integrity}`)
  for (const { keyid, sig } of parsed.data) {
    const key = keys.find((k) => k.keyid === keyid)
    if (!key) continue
    // A key that has expired can't vouch for anything signed after.
    if (key.expires && new Date(key.expires) < now) continue
    try {
      const publicKey = createPublicKey({
        key: Buffer.from(key.key, 'base64'),
        format: 'der',
        type: 'spki',
      })
      if (verify('sha256', message, publicKey, Buffer.from(sig, 'base64'))) return
    } catch {
      // A key or signature that can't be read doesn't vouch for it.
    }
  }
  throw refused(
    'Its registry signature doesn’t check out: it was changed after the registry signed it.',
  )
}
