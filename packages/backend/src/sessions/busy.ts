import type { Session } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'

/** A chat as the database holds it. */
export type SessionRow = NonNullable<ReturnType<Database['reads']['getSession']>>

/** Whether a chat is in the middle of a turn, or waiting for the user's answer in one. */
export const isBusy = (status: Session['status']) =>
  status === 'running' || status === 'waiting_for_user'
