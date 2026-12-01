/**
 * Downloads a release file, trying again when it fails: GitHub's downloads now and then answer
 * with an error that has passed a moment later.
 */
export async function download(url, { attempts = 4, delayMs = 2000 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`${url}: ${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (error) {
      if (attempt >= attempts) throw error
      console.warn(`${error.message}; trying again`)
      await new Promise((resolve) => setTimeout(resolve, delayMs * attempt))
    }
  }
}
