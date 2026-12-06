import { linkPieces } from './linked-text.ts'

/** Plain text whose https addresses are links that open in the browser. */
export function LinkedText({ text }: { text: string }) {
  return (
    <>
      {linkPieces(text).map((piece, i) =>
        'url' in piece ? (
          <a
            // biome-ignore lint/suspicious/noArrayIndexKey: the pieces never move
            key={i}
            href={piece.url}
            onClick={(event) => {
              event.preventDefault()
              // The app hands an https address to the browser.
              window.open(piece.url)
            }}
            className="break-all text-accent underline hover:opacity-80"
          >
            {piece.url}
          </a>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces never move
          <span key={i}>{piece.text}</span>
        ),
      )}
    </>
  )
}
