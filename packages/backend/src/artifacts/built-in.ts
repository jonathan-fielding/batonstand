import { ASPECT_RATIO_META } from '@batonstand/protocol'

/**
 * The templates that come with the app. Each page draws what `data.json` holds, so an agent
 * using one only has to write the data. They set text, never HTML, from it.
 */

export interface BuiltInTemplate {
  id: string
  name: string
  description: string
  instructions: string
  html: string
  /** The example in its instructions, which its preview draws. */
  sample: string
}

const instructions = (shape: string, notes: string) => ({
  sample: shape,
  instructions: `Write the data to \`.context/artifacts/<folder>/data.json\`, shaped as below, then call PublishArtifact with this template. No index.html is needed.

\`\`\`json
${shape}
\`\`\`

${notes}`,
})

/** The page's skeleton: `draw(data, root)` fills it, `make(tag, attributes, ...children)` builds. */
const page = (title: string, ratio: string, css: string, draw: string) => `<!doctype html>
<html>
<head>
<title>${title}</title>
<meta name="${ASPECT_RATIO_META}" content="${ratio}">
<style>
.muted { color: var(--fg-muted); }
${css}
</style>
</head>
<body>
<h1 id="title"></h1>
<main id="root"></main>
<script>
const SVG = 'http://www.w3.org/2000/svg'
function build(element, attributes, children) {
  for (const [name, value] of Object.entries(attributes || {})) element.setAttribute(name, value)
  element.append(...children.filter((child) => child !== undefined && child !== null && child !== ''))
  return element
}
const make = (tag, attributes, ...children) => build(document.createElement(tag), attributes, children)
const draw = (tag, attributes, ...children) => build(document.createElementNS(SVG, tag), attributes, children)
const list = (value) => (Array.isArray(value) ? value : [])
${draw}
const root = document.getElementById('root')
const data = artifact.data()
document.getElementById('title').textContent = (data && data.title) || ''
try {
  if (!data) throw new Error('There’s no data.json beside this page.')
  show(data, root)
} catch (error) {
  root.replaceChildren(make('p', { class: 'muted' }, 'Nothing to show: ' + error.message))
}
</script>
</body>
</html>
`

const diagram = page(
  'Diagram',
  '16/10',
  `svg { display: block; max-width: 100%; height: auto; }
.box { fill: var(--bg-elevated); stroke: var(--border); }
.name { fill: var(--fg); font-weight: 600; }
.detail, .label { fill: var(--fg-muted); font-size: 11px; }
.edge { fill: none; stroke: var(--fg-muted); }`,
  `function show(data, root) {
  const nodes = list(data.nodes)
  if (nodes.length === 0) throw new Error('data.json has no nodes.')
  const edges = list(data.edges)
  const known = new Set(nodes.map((n) => n.id))
  // A node sits one column right of the furthest node pointing at it; loops are cut off.
  const column = new Map(nodes.map((n) => [n.id, 0]))
  for (let pass = 1; pass < nodes.length; pass++) {
    for (const e of edges) {
      if (!known.has(e.from) || !known.has(e.to) || e.from === e.to) continue
      const next = column.get(e.from) + 1
      if (next > column.get(e.to) && next < nodes.length) column.set(e.to, next)
    }
  }
  const [W, H, GX, GY] = [180, 54, 90, 24]
  const filled = new Map()
  const place = new Map()
  for (const node of nodes) {
    const x = column.get(node.id)
    const y = filled.get(x) || 0
    filled.set(x, y + 1)
    place.set(node.id, { x: 8 + x * (W + GX), y: 8 + y * (H + GY) })
  }
  const width = 16 + (Math.max(...column.values()) + 1) * (W + GX) - GX
  // Edges that don't go rightwards loop below their boxes, and need the room.
  const loops = edges.some((e) => place.has(e.from) && place.has(e.to) && place.get(e.to).x <= place.get(e.from).x)
  const height = 16 + Math.max(...filled.values()) * (H + GY) - GY + (loops ? GY * 2 : 0)
  const svg = draw('svg', { viewBox: '0 0 ' + width + ' ' + height, width, role: 'img' })
  svg.append(draw('defs', {}, draw('marker', { id: 'arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 8, markerHeight: 8, orient: 'auto' }, draw('path', { d: 'M0 0L8 4L0 8z', fill: 'var(--fg-muted)' }))))
  for (const e of edges) {
    const a = place.get(e.from)
    const b = place.get(e.to)
    if (!a || !b) continue
    const forward = b.x > a.x
    const from = forward ? { x: a.x + W, y: a.y + H / 2 } : { x: a.x + W / 2, y: a.y + H }
    const to = forward ? { x: b.x, y: b.y + H / 2 } : { x: b.x + W / 2, y: b.y + H }
    const bend = forward ? 'C' + (from.x + GX / 2) + ' ' + from.y + ' ' + (to.x - GX / 2) + ' ' + to.y : 'C' + from.x + ' ' + (from.y + GY * 1.5) + ' ' + to.x + ' ' + (to.y + GY * 1.5)
    svg.append(draw('path', { class: 'edge', d: 'M' + from.x + ' ' + from.y + ' ' + bend + ' ' + to.x + ' ' + to.y, 'marker-end': 'url(#arrow)' }))
    // Above a straight edge; under the lowest point of a loop.
    const labelY = forward ? (from.y + to.y) / 2 - 5 : (from.y + to.y) / 2 + GY * 1.5 * 0.75 + 12
    if (e.label) svg.append(draw('text', { class: 'label', x: (from.x + to.x) / 2, y: labelY, 'text-anchor': 'middle' }, String(e.label)))
  }
  for (const node of nodes) {
    const { x, y } = place.get(node.id)
    svg.append(draw('rect', { class: 'box', x, y, width: W, height: H, rx: 8 }))
    svg.append(draw('text', { class: 'name', x: x + W / 2, y: y + (node.detail ? 23 : 32), 'text-anchor': 'middle' }, String(node.label || node.id)))
    if (node.detail) svg.append(draw('text', { class: 'detail', x: x + W / 2, y: y + 40, 'text-anchor': 'middle' }, String(node.detail)))
  }
  root.append(svg)
}`,
)

const sequence = page(
  'Sequence diagram',
  '4/3',
  `svg { display: block; max-width: 100%; height: auto; }
.box { fill: var(--bg-elevated); stroke: var(--border); }
.name { fill: var(--fg); font-weight: 600; }
.label { fill: var(--fg); font-size: 12px; }
.life { stroke: var(--border); }
.message { stroke: var(--fg-muted); }`,
  `function show(data, root) {
  const people = list(data.participants).map(String)
  const messages = list(data.messages)
  if (people.length === 0) throw new Error('data.json has no participants.')
  const [W, GAP, STEP] = [150, 50, 44]
  const centre = (name) => 8 + people.indexOf(String(name)) * (W + GAP) + W / 2
  const width = 16 + people.length * (W + GAP) - GAP
  const height = 70 + messages.length * STEP + 16
  const svg = draw('svg', { viewBox: '0 0 ' + width + ' ' + height, width, role: 'img' })
  svg.append(draw('defs', {}, draw('marker', { id: 'arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 8, markerHeight: 8, orient: 'auto' }, draw('path', { d: 'M0 0L8 4L0 8z', fill: 'var(--fg-muted)' }))))
  for (const name of people) {
    const x = centre(name)
    svg.append(draw('line', { class: 'life', x1: x, y1: 44, x2: x, y2: height - 8 }))
    svg.append(draw('rect', { class: 'box', x: x - W / 2, y: 8, width: W, height: 36, rx: 8 }))
    svg.append(draw('text', { class: 'name', x, y: 31, 'text-anchor': 'middle' }, name))
  }
  messages.forEach((m, i) => {
    if (!people.includes(String(m.from)) || !people.includes(String(m.to))) throw new Error('Message ' + (i + 1) + ' names someone who isn’t a participant.')
    const [a, b, y] = [centre(m.from), centre(m.to), 82 + i * STEP]
    const dashes = m.reply ? { 'stroke-dasharray': '5 4' } : {}
    if (a === b) {
      svg.append(draw('path', { class: 'message', fill: 'none', d: 'M' + a + ' ' + (y - 10) + 'h36v16h-34', 'marker-end': 'url(#arrow)', ...dashes }))
      svg.append(draw('text', { class: 'label', x: a + 44, y: y + 2 }, String(m.label || '')))
    } else {
      svg.append(draw('line', { class: 'message', x1: a, y1: y, x2: b, y2: y, 'marker-end': 'url(#arrow)', ...dashes }))
      svg.append(draw('text', { class: 'label', x: (a + b) / 2, y: y - 7, 'text-anchor': 'middle' }, String(m.label || '')))
    }
  })
  root.append(svg)
}`,
)

const performance = page(
  'Performance',
  '16/10',
  `#root { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; }
.card { background: var(--bg-elevated); border: 1px solid var(--border); border-radius: 8px; padding: 14px; }
.value { font-size: 28px; font-weight: 600; }
.better { color: var(--success); } .worse { color: var(--danger); }
.bar { height: 6px; border-radius: 3px; background: var(--accent); margin-top: 4px; }
.bar.before { background: var(--border); }
.notes { grid-column: 1 / -1; }`,
  `function show(data, root) {
  const metrics = list(data.metrics)
  if (metrics.length === 0) throw new Error('data.json has no metrics.')
  for (const m of metrics) {
    const unit = m.unit ? ' ' + m.unit : ''
    const card = make('section', { class: 'card' }, make('div', { class: 'muted' }, String(m.label)), make('div', { class: 'value' }, Number(m.value).toLocaleString() + unit))
    if (typeof m.baseline === 'number') {
      const change = m.baseline === 0 ? 0 : ((m.value - m.baseline) / Math.abs(m.baseline)) * 100
      const good = (m.better === 'higher') === change > 0
      const tone = Math.abs(change) < 0.05 ? 'muted' : good ? 'better' : 'worse'
      card.append(make('div', { class: tone }, (change > 0 ? '+' : '') + change.toFixed(1) + '% from ' + Number(m.baseline).toLocaleString() + unit))
      const most = Math.max(Math.abs(m.value), Math.abs(m.baseline)) || 1
      for (const [kind, n] of [['bar before', m.baseline], ['bar', m.value]]) {
        const bar = make('div', { class: kind })
        bar.style.width = (Math.abs(n) / most) * 100 + '%'
        card.append(bar)
      }
    }
    root.append(card)
  }
  if (data.notes) root.append(make('p', { class: 'notes muted' }, String(data.notes)))
}`,
)

const slideshow = page(
  'Slides',
  '16/9',
  `body { display: flex; flex-direction: column; height: 100vh; }
#title { font-size: 13px; color: var(--fg-muted); }
#root { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.slide { flex: 1; overflow: auto; }
.slide h2 { font-size: 28px; }
.slide p, .slide li { font-size: 17px; }
nav { display: flex; gap: 8px; align-items: center; justify-content: flex-end; }
button { font: inherit; color: var(--fg); background: var(--bg-elevated); border: 1px solid var(--border); border-radius: 6px; padding: 2px 12px; }
button:disabled { opacity: 0.4; }`,
  `function show(data, root) {
  const slides = list(data.slides)
  if (slides.length === 0) throw new Error('data.json has no slides.')
  const stage = make('section', { class: 'slide', 'aria-live': 'polite' })
  const count = make('span', { class: 'muted' })
  const back = make('button', { type: 'button' }, 'Back')
  const next = make('button', { type: 'button' }, 'Next')
  let at = 0
  function go(to) {
    at = Math.max(0, Math.min(slides.length - 1, to))
    const s = slides[at]
    stage.replaceChildren(make('h2', {}, String(s.title || '')))
    if (s.text) stage.append(make('p', {}, String(s.text)))
    if (list(s.bullets).length) stage.append(make('ul', {}, ...list(s.bullets).map((b) => make('li', {}, String(b)))))
    if (s.code) stage.append(make('pre', {}, String(s.code)))
    count.textContent = at + 1 + ' of ' + slides.length
    back.disabled = at === 0
    next.disabled = at === slides.length - 1
  }
  back.onclick = () => go(at - 1)
  next.onclick = () => go(at + 1)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') go(at + 1)
    if (event.key === 'ArrowLeft') go(at - 1)
  })
  root.append(stage, make('nav', {}, count, back, next))
  go(0)
}`,
)

export const BUILT_IN_TEMPLATES: readonly BuiltInTemplate[] = [
  {
    id: 'diagram',
    name: 'Diagram',
    description: 'Boxes and arrows: how parts connect, or what flows where.',
    ...instructions(
      `{ "title": "Request path",
  "nodes": [{ "id": "web", "label": "Web app", "detail": "React" }, { "id": "api", "label": "API" }],
  "edges": [{ "from": "web", "to": "api", "label": "HTTP" }] }`,
      'Columns run left to right, following the edges. Keep labels short; under about 20 nodes reads well.',
    ),
    html: diagram,
  },
  {
    id: 'sequence-diagram',
    name: 'Sequence diagram',
    description: 'Messages between participants, in order.',
    ...instructions(
      `{ "title": "Sign-in",
  "participants": ["App", "Server"],
  "messages": [{ "from": "App", "to": "Server", "label": "start" }, { "from": "Server", "to": "App", "label": "code", "reply": true }] }`,
      '`reply` draws a dashed line. Messages are listed from top to bottom.',
    ),
    html: sequence,
  },
  {
    id: 'performance',
    name: 'Performance',
    description: 'Measurements, compared with what they were before.',
    ...instructions(
      `{ "title": "Cold start",
  "metrics": [{ "label": "First paint", "value": 420, "unit": "ms", "baseline": 610, "better": "lower" }],
  "notes": "How it was measured." }`,
      '`better` is `lower` unless set to `higher`. Only report numbers you measured, and say how in `notes`.',
    ),
    html: performance,
  },
  {
    id: 'slideshow',
    name: 'Slideshow',
    description: 'Slides to step through, with the arrow keys or buttons.',
    ...instructions(
      `{ "title": "What changed",
  "slides": [{ "title": "Why", "text": "One idea per slide.", "bullets": ["Short", "Plain"], "code": "optional" }] }`,
      'Keep each slide to what fits without scrolling.',
    ),
    html: slideshow,
  },
]
