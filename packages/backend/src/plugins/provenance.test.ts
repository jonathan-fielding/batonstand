import { describe, expect, it } from 'vitest'
import fixture from './fixtures/semver-7.8.6.attestations.json' with { type: 'json' }
import { checkProvenance } from './provenance.ts'

/** What the npm registry served for semver 7.8.6 on 2026-11-30: a real signed provenance. */
const SEMVER = {
  name: 'semver',
  version: '7.8.6',
  sha512:
    'f65a52494e0c972de6aedaeec0bb3578b2bafa0cdbcea78117044d8c88c4fbd2ee0e959d61cb6b4254377a3d489608bb8249e9b134673e82cff03a421ea1c827',
}

const copy = () => structuredClone(fixture)
type Fixture = ReturnType<typeof copy>
const slsa = (data: Fixture) => {
  const found = data.attestations.find((a) => a.predicateType.includes('slsa'))
  if (!found) throw new Error('no provenance in the fixture')
  return found.bundle as { dsseEnvelope: { payload: string } }
}

describe('checkProvenance', () => {
  it('says where a package was built, from a real attestation', () => {
    expect(checkProvenance(fixture, SEMVER)).toEqual({
      repository: 'github.com/npm/node-semver',
      builder: 'GitHub Actions',
    })
  })

  it('is nothing where there’s no provenance', () => {
    const data = copy()
    data.attestations = data.attestations.filter((a) => !a.predicateType.includes('slsa'))
    expect(checkProvenance(data, SEMVER)).toBeNull()
  })

  it('refuses one that’s about other bytes, or another package', () => {
    const other = /about a different package/
    expect(() => checkProvenance(fixture, { ...SEMVER, sha512: 'ab'.repeat(64) })).toThrow(other)
    expect(() => checkProvenance(fixture, { ...SEMVER, name: 'my-theme' })).toThrow(other)
    expect(() => checkProvenance(fixture, { ...SEMVER, version: '7.8.7' })).toThrow(other)
  })

  it('refuses one whose statement was changed after signing', () => {
    const data = copy()
    const bundle = slsa(data)
    const statement = Buffer.from(bundle.dsseEnvelope.payload, 'base64').toString()
    bundle.dsseEnvelope.payload = Buffer.from(
      statement.replaceAll('pkg:npm/semver@7.8.6', 'pkg:npm/my-theme@1.0.0'),
    ).toString('base64')
    expect(() => checkProvenance(data, { ...SEMVER, name: 'my-theme', version: '1.0.0' })).toThrow(
      /doesn’t check out/,
    )
  })

  it('refuses what it can’t read', () => {
    expect(() => checkProvenance({ nothing: true }, SEMVER)).toThrow(/couldn’t be read/)
    const broken = {
      attestations: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: 1 }],
    }
    expect(() => checkProvenance(broken, SEMVER)).toThrow(/doesn’t check out/)
  })
})
