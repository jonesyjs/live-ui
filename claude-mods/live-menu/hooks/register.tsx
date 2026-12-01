import { atom, read, update } from 'claude-code'
import type { Hook, Register } from 'claude-code'

type Api = Parameters<Hook<'session.start'>>[0]

import type { Editor, Snapshot, View } from '../types'

// Live UI project on this laptop (server.js, genui/, ui-state/).
const ROOT = '/Users/simon/Desktop/small-apps/live-ui'
const PANE = 'live-menu'
const empty: Snapshot = { editor: null, views: [], isServerUp: false }
const snap = atom({ plugin: 'live-menu', key: 'snap' } as const, empty)

const isDoc = (f: string) => /\.(md|markdown|txt)$/i.test(f)
const base = (f: string) => f.split('/').pop() ?? f
const ago = (ms: number, now: number) => {
  const s = Math.max(0, Math.round((now - ms) / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`
}

// Look at the editor context and the screen's views every few seconds.
async function refresh($: Api): Promise<void> {
  let editor: Editor | null = null
  try {
    editor = JSON.parse(await $.fs.read(`${ROOT}/ui-state/editor.json`))
  } catch {}
  let views: View[] = []
  try {
    const list = await $.fs.list(`${ROOT}/genui`)
    const json = list.filter((x: any) => x.kind === 'file' && x.name.endsWith('.json') && x.name !== 'opus-status.json')
    json.sort((a: any, b: any) => b.mtimeMs - a.mtimeMs)
    for (const f of json.slice(0, 6)) {
      let title = f.name.replace(/\.json$/, '')
      try {
        title = JSON.parse(await $.fs.read(`${ROOT}/genui/${f.name}`)).title || title
      } catch {}
      views.push({ file: f.name, title, mtimeMs: f.mtimeMs })
    }
  } catch {}
  let isServerUp = false
  try {
    isServerUp = (await $.http.fetch('http://127.0.0.1:4317/')).status < 500
  } catch {}
  const next: Snapshot = { editor, views, isServerUp }
  const old = await read($, snap)
  if (JSON.stringify(old) !== JSON.stringify(next)) await update($, snap, () => next)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'live-menu', description: 'Open the Live UI menu beside the chat' })
    void $.ui.open({ id: PANE, title: 'Live UI' })
    void refresh($)
    $.clock.every(3000, () => refresh($))
    return next(e)
  })

  on('command.run', { command: 'live-menu' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Live UI' })
    await refresh($)
    return { text: 'Live UI menu opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const s = await read($, snap)
    const now = await $.clock.now()
    const ask = (text: string) => () => void $.prompt.submit({ text })
    const ed = s.editor
    const actions: { key: string; label: string; text: string }[] = []

    if (ed && isDoc(ed.file)) {
      actions.push({ key: 'visual', label: `Visualise ${base(ed.file)}`, text: `Use the visualize-doc skill to put "${ed.file}" on the live screen as the easiest-to-consume view. There is no show_view tool here, so use the skill's fallback: validate with node ${ROOT}/genui-app/scripts/validate.mjs and write to ${ROOT}/genui/.` })
      actions.push({ key: 'summary', label: 'Summarise this doc', text: `Summarise "${ed.file}" briefly.` })
    } else if (ed) {
      actions.push({ key: 'explain', label: `Explain ${base(ed.file)}`, text: `Explain briefly what "${ed.file}" does.` })
    }
    if (ed?.selection) {
      const [a, b] = ed.selectionLines ?? []
      actions.push({ key: 'sel', label: `Explain lines ${a}-${b}`, text: `Explain this selection from "${ed.file}" (lines ${a}-${b}):\n\n${ed.selection}` })
    }
    if (ed) {
      const dir = ed.file.split('/').slice(0, -1).join('/')
      actions.push({ key: 'folder', label: 'Show this folder on screen', text: `Put a file tree of "${dir}" on the live screen: write a json-render spec with the FileTree component to ${ROOT}/genui/files.json (validate with node ${ROOT}/genui-app/scripts/validate.mjs first).` })
    }
    actions.push({ key: 'progress', label: 'What are we working on?', text: 'Read the PROGRESS.md files of the active streams in My Drive (see AGENTS.md index) and tell me briefly what is in progress and next.' })

    // Re-saving a view makes the screen jump to it (it follows the newest change).
    const bring = (file: string) => async () => {
      const p = `${ROOT}/genui/${file}`
      await $.fs.write(p, await $.fs.read(p))
      await refresh($)
    }

    return (
      <Box flexDirection="column" gap={1}>
        <Text dimColor>
          {s.isServerUp ? '● live server on' : '○ live server off (Live UI: Start)'}
          {ed ? `  ·  ${ed.relative}` : ''}
        </Text>
        <Box flexDirection="column">
          <Text bold>For now</Text>
          {actions.map((a, i) => (
            <Button key={a.key} hotkey={String(i + 1)} plain onPress={ask(a.text)} label={a.label} />
          ))}
        </Box>
        {s.views.length > 0 && (
          <Box flexDirection="column">
            <Text bold>On the screen</Text>
            {s.views.map(v => (
              <Button key={`view:${v.file}`} dimColor onPress={bring(v.file)}>
                {v.title} <Text dimColor>{ago(v.mtimeMs, now)}</Text>
              </Button>
            ))}
          </Box>
        )}
      </Box>
    )
  })
}
