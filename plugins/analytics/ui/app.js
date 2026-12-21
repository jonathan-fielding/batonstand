const report = document.querySelector('#report')
const state = document.querySelector('#state')
const pause = document.querySelector('#pause')
let days = 30
let paused = false

const SVG = 'http://www.w3.org/2000/svg'
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const TIMES = ['under 10s', '10–30s', '30s–1m', '1–2m', '2–5m', '5–15m', '15m or more']

function element(tag, props = {}, ...children) {
  const made = document.createElement(tag)
  Object.assign(made, props)
  made.append(...children)
  return made
}

function drawn(tag, attributes = {}, title) {
  const made = document.createElementNS(SVG, tag)
  for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, value)
  if (title) {
    const said = document.createElementNS(SVG, 'title')
    said.textContent = title
    made.append(said)
  }
  return made
}

const sum = (rows, key = 'count') => (rows ?? []).reduce((total, row) => total + row[key], 0)

function duration(ms) {
  if (ms < 1000) return '0s'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60
    ? `${minutes}m ${seconds % 60}s`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** The range of turn times that a share of turns falls within. */
function within(rows, share) {
  const wanted = sum(rows) * share
  let seen = 0
  for (const name of TIMES) {
    seen += rows?.find((row) => row.dimension === name)?.count ?? 0
    if (seen > 0 && seen >= wanted) return name
  }
  return '–'
}

function card(title, ...content) {
  return element('section', {}, element('h2', { textContent: title }), ...content)
}

function figure(title, value, note = '') {
  return card(
    title,
    element('div', { className: 'figure', textContent: value }),
    element('div', { className: 'muted', textContent: note }),
  )
}

function bars(title, rows, label = (row) => row.dimension, note) {
  if (!rows?.length)
    return card(title, element('p', { className: 'muted', textContent: 'Nothing yet.' }))
  const most = Math.max(...rows.map((row) => row.count))
  const table = element('table')
  for (const row of rows.slice(0, 15)) {
    const bar = drawn('svg', { width: '100%', height: 8 })
    bar.append(drawn('rect', { width: `${(100 * row.count) / most}%`, height: 8, rx: 2 }))
    const name = label(row)
    table.append(
      element(
        'tr',
        {},
        element('th', { scope: 'row', textContent: name, title: name }),
        element('td', { className: 'bar' }, bar),
        element('td', { className: 'number', textContent: row.count }),
      ),
    )
  }
  return card(
    title,
    table,
    ...(note ? [element('p', { className: 'muted', textContent: note })] : []),
  )
}

function perDay(rows) {
  const counts = new Map(rows.map((row) => [row.day, row.count]))
  const most = Math.max(1, ...counts.values())
  const width = 900
  const height = 80
  const chart = drawn('svg', {
    viewBox: `0 0 ${width} ${height + 14}`,
    width: '100%',
    role: 'img',
    'aria-label': 'Turns each day',
  })
  const step = width / days
  const date = new Date()
  date.setDate(date.getDate() - (days - 1))
  for (let index = 0; index < days; index++) {
    const two = (n) => String(n).padStart(2, '0')
    const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
    const count = counts.get(day) ?? 0
    const tall = (height * count) / most
    chart.append(
      drawn(
        'rect',
        { x: index * step + 1, y: height - tall, width: Math.max(1, step - 2), height: tall },
        `${day}: ${count}`,
      ),
    )
    if (index === 0 || index === days - 1) {
      const text = drawn('text', {
        x: index === 0 ? 0 : width,
        y: height + 12,
        'text-anchor': index === 0 ? 'start' : 'end',
      })
      text.textContent = day
      chart.append(text)
    }
    date.setDate(date.getDate() + 1)
  }
  const section = card('Turns each day', chart)
  section.className = 'wide'
  return section
}

function whenYouWork(rows) {
  const counts = new Map((rows ?? []).map((row) => [row.dimension, row.count]))
  const most = Math.max(1, ...counts.values())
  const chart = drawn('svg', {
    viewBox: '0 0 896 150',
    width: '100%',
    role: 'img',
    'aria-label': 'Your messages by weekday and hour',
  })
  WEEKDAYS.forEach((name, day) => {
    const label = drawn('text', { x: 0, y: day * 19 + 12 })
    label.textContent = name
    chart.append(label)
    for (let hour = 0; hour < 24; hour++) {
      const count = counts.get(`${day}-${hour}`) ?? 0
      chart.append(
        drawn(
          'rect',
          {
            x: 32 + hour * 36,
            y: day * 19,
            width: 33,
            height: 16,
            rx: 2,
            'fill-opacity': count ? 0.2 + (0.8 * count) / most : 0.07,
          },
          `${name} ${hour}:00 – ${count}`,
        ),
      )
    }
  })
  for (const hour of [0, 6, 12, 18]) {
    const label = drawn('text', { x: 32 + hour * 36, y: 146 })
    label.textContent = `${hour}:00`
    chart.append(label)
  }
  const section = card('When you send messages', chart)
  section.className = 'wide'
  return section
}

/** What was done with changes: goals carried out across several workspaces. */
function changes(t) {
  const started = t.changes?.find((row) => row.dimension === 'started')?.count ?? 0
  const turns = sum(t.turnPlaces)
  const inChanges = t.turnPlaces?.find((row) => row.dimension === 'in a change')?.count ?? 0
  const merged = t.changesShipped?.find((row) => row.dimension === 'merged')
  const opened = t.changesShipped?.find((row) => row.dimension === 'open')
  const breaking = sum(t.changeBreaking)
  return [
    figure('Changes started', started),
    figure(
      'Turns in changes',
      turns ? `${Math.round((100 * inChanges) / turns)}%` : '–',
      `${inChanges} of ${turns}`,
    ),
    figure(
      'Time to all pull requests open',
      opened ? duration(opened.sum / opened.count) : '–',
      opened ? `${opened.count} changes` : '',
    ),
    figure(
      'Time to all merged',
      merged ? duration(merged.sum / merged.count) : '–',
      merged ? `${merged.count} changes · ${breaking} with a breaking notice` : '',
    ),
    bars('Workspaces in a change', t.changeSizes),
    bars('How changes began', t.changeOrigins),
    bars('Workspaces added or removed later', t.changeWorkspaces),
    bars('Messages between agents', t.changeMessages),
  ]
}

function show(data) {
  paused = data.paused
  pause.textContent = paused ? 'Resume' : 'Pause'
  state.textContent = paused ? 'Recording is paused.' : `Since ${data.since}.`
  for (const button of document.querySelectorAll('[data-days]')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.days) === days))
  }
  const t = data.totals
  const turns = sum(t.turns)
  const decisions = sum(t.approvals)
  const allowed = t.approvals?.find((row) => row.dimension === 'allow')?.count ?? 0
  report.replaceChildren(
    figure('Chats started', sum(t.chats)),
    figure(
      'Turns',
      turns,
      data.turnsPerChat === null
        ? ''
        : `${data.turnsPerChat.toFixed(1)} a chat, over the events kept`,
    ),
    figure(
      'Average turn',
      turns ? duration(sum(t.turns, 'sum') / turns) : '–',
      turns ? `Half: ${within(t.turnTimes, 0.5)} · 9 in 10: up to ${within(t.turnTimes, 0.9)}` : '',
    ),
    figure(
      'Approvals allowed',
      decisions ? `${Math.round((100 * allowed) / decisions)}%` : '–',
      `${decisions} answered`,
    ),
    perDay(data.turnsByDay),
    whenYouWork(t.hours),
    bars('Tools used', t.tools),
    bars('How turns ended', t.turns),
    bars(
      'Turn times',
      TIMES.flatMap((name) => t.turnTimes?.filter((row) => row.dimension === name) ?? []),
    ),
    bars('Models', t.turnModels),
    bars('Messages from', t.messages),
    bars('How messages were sent', t.modes),
    bars('Approvals', t.approvals),
    bars('How long approvals lasted', t.approvalScopes),
    bars('Errors', t.errors, (row) => `${row.dimension} (last ${row.last})`),
    bars('Parts of the app used', t.surfaces),
    ...changes(t),
    bars('Workspaces', t.workspaces),
    bars('Pull requests', t.pullRequests),
    bars('Plugins', t.plugins),
    bars('App launches', t.launches),
  )
}

async function ask(message) {
  try {
    show(await window.batonstand.request({ days, ...message }))
  } catch (error) {
    state.textContent = `Couldn’t read the usage data: ${error.message}`
  }
}

for (const button of document.querySelectorAll('[data-days]')) {
  button.addEventListener('click', () => {
    days = Number(button.dataset.days)
    void ask({ type: 'summary' })
  })
}
document.querySelector('#refresh').addEventListener('click', () => void ask({ type: 'summary' }))
pause.addEventListener('click', () => void ask({ type: 'setPaused', paused: !paused }))
document.querySelector('#delete').addEventListener('click', () => void ask({ type: 'delete' }))
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void ask({ type: 'summary' })
})
void ask({ type: 'summary' })
