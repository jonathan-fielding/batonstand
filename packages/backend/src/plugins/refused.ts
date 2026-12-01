import { ProtocolError } from '@batonstand/protocol'

/** Why a plugin can't be installed. */
export const refused = (why: string) => new ProtocolError('plugin_refused', why)
