import { z } from 'zod'

/** Something the backend did on its own that the user should hear of, shown as a toast. */
export const Notice = z.object({
  id: z.string(),
  text: z.string(),
  tone: z.enum(['info', 'success', 'warning']),
  /** An archived workspace the toast offers to bring back. */
  unarchive: z.string().optional(),
  /** Installed plugins changed: what shows them, and the themes, should be asked for again. */
  plugins: z.boolean().optional(),
})
export type Notice = z.infer<typeof Notice>
