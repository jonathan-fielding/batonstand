// The fuses the app requires, and a check for them. Used by verify-fuses.mjs and
// verify-package.mjs.
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses'

const expected = {
  [FuseV1Options.RunAsNode]: FuseState.DISABLE,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: FuseState.DISABLE,
  [FuseV1Options.EnableNodeCliInspectArguments]: FuseState.DISABLE,
  [FuseV1Options.EnableCookieEncryption]: FuseState.ENABLE,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: FuseState.ENABLE,
  [FuseV1Options.OnlyLoadAppFromAsar]: FuseState.ENABLE,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: FuseState.DISABLE,
}

/** Returns one line per fuse, and whether they all match. */
export async function checkFuses(appPath) {
  const wire = await getCurrentFuseWire(appPath)
  const lines = []
  let ok = true
  for (const [option, state] of Object.entries(expected)) {
    const matches = wire[option] === state
    ok &&= matches
    const want = state === FuseState.ENABLE ? 'on' : 'off'
    lines.push(`${matches ? 'ok  ' : 'FAIL'} ${FuseV1Options[option]} should be ${want}`)
  }
  return { ok, lines }
}
