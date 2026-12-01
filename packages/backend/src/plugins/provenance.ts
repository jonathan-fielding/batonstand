import type { Provenance } from '@batonstand/protocol'
import { bundleFromJSON } from '@sigstore/bundle'
import { ASN1Obj, X509Certificate } from '@sigstore/core'
import { TrustedRoot } from '@sigstore/protobuf-specs'
import { toSignedEntity, toTrustMaterial, Verifier } from '@sigstore/verify'
import { z } from 'zod'
import { refused } from './refused.ts'
// Sigstore's public trust roots (github.com/sigstore/root-signing, targets/trusted_root.json,
// at c9bda74). Bundled so that checking provenance contacts nobody; update it with the app.
import trustedRoot from './sigstore-trusted-root.json' with { type: 'json' }

/**
 * npm provenance: a Sigstore-signed statement of where a package was built. It's
 * checked here: the signature, its certificate from Sigstore's authority, the public log's
 * record of it, and that it's about these very bytes.
 */

const SLSA = /^https:\/\/slsa\.dev\/provenance\//

/** The build services npm takes provenance from, by who vouched for the signer. */
const BUILDERS: Record<string, string> = {
  'https://token.actions.githubusercontent.com': 'GitHub Actions',
  'https://gitlab.com': 'GitLab CI',
}

/** Fulcio's certificate extensions: the repository the build ran for. */
const SOURCE_REPOSITORY = '1.3.6.1.4.1.57264.1.12'

export const Attestations = z.object({
  attestations: z.array(z.object({ predicateType: z.string(), bundle: z.unknown() })),
})

const Statement = z.object({
  subject: z.array(z.object({ name: z.string(), digest: z.record(z.string(), z.string()) })),
})

/** How a statement names an npm package. */
const purl = (name: string, version: string) => `pkg:npm/${name.replace('@', '%40')}@${version}`

export interface Subject {
  name: string
  version: string
  /** The SHA-512 of the tarball, in hex. */
  sha512: string
}

/**
 * The provenance among a package's attestations, checked against the package; null if there's
 * none. Throws if there's some that doesn't hold up: that's worse than none.
 */
export function checkProvenance(attestations: unknown, subject: Subject): Provenance | null {
  const parsed = Attestations.safeParse(attestations)
  if (!parsed.success) throw refused('Its provenance couldn’t be read.')
  const found = parsed.data.attestations.find((a) => SLSA.test(a.predicateType))
  if (!found) return null
  const fail = (why: string) => refused(`Its provenance doesn’t check out: ${why}.`)
  try {
    const bundle = bundleFromJSON(found.bundle)
    const signer = new Verifier(toTrustMaterial(TrustedRoot.fromJSON(trustedRoot))).verify(
      toSignedEntity(bundle),
    )
    const builder = BUILDERS[signer.identity?.extensions?.issuer ?? '']
    if (!builder) throw fail('it wasn’t signed by a build service npm trusts')

    if (bundle.content.$case !== 'dsseEnvelope') throw fail('it isn’t a signed statement')
    const { payload, payloadType } = bundle.content.dsseEnvelope
    if (payloadType !== 'application/vnd.in-toto+json') throw fail('it isn’t a statement')
    const statement = Statement.parse(JSON.parse(payload.toString('utf8')))
    const about = statement.subject.some(
      (s) => s.name === purl(subject.name, subject.version) && s.digest.sha512 === subject.sha512,
    )
    if (!about) throw fail('it’s about a different package')

    // From the certificate, which Sigstore filled in, not from what the build itself wrote.
    const { content } = bundle.verificationMaterial
    const raw =
      content.$case === 'certificate'
        ? content.certificate.rawBytes
        : content.$case === 'x509CertificateChain'
          ? content.x509CertificateChain.certificates[0]?.rawBytes
          : undefined
    if (!raw) throw fail('it has no certificate')
    const extension = X509Certificate.parse(Buffer.from(raw)).extension(SOURCE_REPOSITORY)
    if (!extension) throw fail('it doesn’t say which repository it was built from')
    const repository = ASN1Obj.parseBuffer(Buffer.from(extension.value)).value.toString('utf8')
    return { repository: repository.replace(/^https:\/\//, ''), builder }
  } catch (error) {
    if ((error as { code?: string }).code === 'plugin_refused') throw error
    throw fail(error instanceof Error ? error.message : String(error))
  }
}
