// Entry point of the file search thread (fuzzy matching stays off the backend's
// event loop, which carries terminals and chats). It keeps each workspace's paths.
import { parentPort } from 'node:worker_threads'
import { parseListing, rankFiles } from './rank.ts'
import type { RankerRequest, RankerResponse } from './ranker.ts'

if (!parentPort) throw new Error('The file search must run in a worker thread')
const port = parentPort
const listings = new Map<string, ReturnType<typeof parseListing>>()

port.on('message', (message: RankerRequest) => {
  if (message.kind === 'list') {
    listings.set(message.workspaceId, parseListing(message.listing))
    return
  }
  const reply = (response: RankerResponse) => port.postMessage(response)
  try {
    const listing = listings.get(message.workspaceId)
    if (!listing) throw new Error('No files are listed for the workspace')
    const paths = message.filesOnly ? listing.files : listing.paths
    reply({ id: message.id, files: rankFiles(paths, message.query) })
  } catch (error) {
    reply({ id: message.id, error: (error as Error).message })
  }
})
