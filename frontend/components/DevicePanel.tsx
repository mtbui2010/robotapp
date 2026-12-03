'use client'
import { useState, useEffect, useCallback } from 'react'
import { api } from '../lib/api'
import type { ClientEntry, ClientType, LocationsInfo, PoolKind, PoolLevel, RosScanResult } from '../lib/types'
import type { Robot } from '../lib/api'
import TEMPLATES_RAW from '../lib/ros_templates.json'
import PanelSearch from './PanelSearch'
import PopoverButton from './PopoverButton'
import { WARM_KINDS_DEFAULT, WARM_KIND_LIST, readWarmKinds, toggleWarmKind, writeWarmKinds } from '../lib/warmKinds'
import FleetEditor from './FleetEditor'
import { useFleets } from './useFleets'
import { fleetsUsing, parseSelection, selectorOptions } from '../lib/fleetEdit'
import { followRobot, forgetRobot } from '../lib/fleetRegistry'
import { optionText, robotKey, type SessionMark } from '../lib/robotSessions'
import { failedRobotToManage, unreachableMessage, type FailedPick } from '../lib/failedSwitch'
import ServerListEditor, {
  KIND_DEFAULT_NAME, STATUS_DOT, defaultRows, rowsError, rowsFromConfig, rowsToConfig, type ServerRow,
} from './ServerListEditor'

interface RosTemplate {
  id: string
  label: string
  interfaces: string[]
  keywords: string[]
  conn_types: string[]
  builtin: boolean
  description: string
  encode_func: string | null
  decode_func: string | null
  cancel_func?: string | null      // actions only — how to stop an unfinished goal
}

const TEMPLATES = TEMPLATES_RAW as RosTemplate[]

function recommendTemplates(iface: string, connType: string): RosTemplate[] {
  const scored = TEMPLATES
    .filter(t => t.conn_types.includes(connType))
    .map(t => {
      let score = 0
      if (t.interfaces.includes(iface)) score += 10
      t.keywords.forEach(kw => { if (iface.includes(kw)) score += 1 })
      return { t, score }
    })
    .filter(({ score, t }) => score > 0 || t.keywords.length === 0)
    .sort((a, b) => b.score - a.score)
  return scored.map(({ t }) => t)
}

// Prefilled into the `cancel_func` box whenever a ROS action connection is
// created, so every new action starts from a working stop instead of a blank
// editor. It spells out what the backend does by default (see
// ActionClientAgent.cancel) — edit it when the action needs something else.
const DEFAULT_CANCEL_FUNC = `def cancel_func(node, agent):
    for h in list(agent._goal_handles):   # goals this process is waiting on
        h.cancel_goal_async()
    return agent.cancel_all_goals()       # + CANCEL_ALL for anything else`

// Connection id of a SwitchBot from its place: 'laundry room' → 'switchbot_laundry_room'.
const switchbotId = (loc: string) =>
  'switchbot_' + (loc.trim().toLowerCase().replace(/[^a-z0-9가-힣]+/g, '_').replace(/^_|_$/g, '') || 'light')

const TYPE_LABELS: Record<ClientType, string> = {
  ros_service: 'ROS Service',
  ros_topic:   'ROS Topic',
  ros_action:  'ROS Action',
  webrtc:      'WebRTC',
  llm:         'LLM',
  tcp:         'TCP/IP',
  zmq:         'ZeroMQ',
  websocket:   'WebSocket',
  http:        'HTTP / REST',
  visionserve: 'VisionServe (old: one server)',
  switchbot:   'SwitchBot (BLE)',
  stt:         'Speech-to-text (old: one server)',
  vlms:        'VLMs — Ollama / ChatGPT / Gemini / Claude',
  visions:     'Visions — visionserve',
  voices:      'Voices — Whisper',
}

// AI-server connections: one role, servers in fallback order (robot_agent/connect/pool.py). The older
// one-server types are listed under the same heading and can still be edited, but not added.
const POOL_KINDS: PoolKind[] = ['vlms', 'visions', 'voices']
const isPool = (t: ClientType): t is PoolKind => (POOL_KINDS as string[]).includes(t)
const LEGACY_TYPES: ClientType[] = ['llm', 'visionserve', 'stt']
const KIND_OF: Partial<Record<ClientType, PoolKind>> = {
  vlms: 'vlms', visions: 'visions', voices: 'voices', llm: 'vlms', visionserve: 'visions', stt: 'voices',
}
const KIND_HEAD: Record<PoolKind, string> = { vlms: 'VLMs', visions: 'Visions', voices: 'Voices' }
const LEVEL_DOT: Record<PoolLevel, string> = {
  ok: 'bg-green-500', warn: 'bg-amber-400', error: 'bg-red-500', unknown: 'bg-gray-300',
}
const LEVEL_TITLE: Record<PoolLevel, string> = {
  ok: 'Main server works', warn: 'Main server not working — a fallback server serves the calls',
  error: 'No server works', unknown: 'Not tried yet',
}

type LLMProvider = 'llama' | 'chatgpt' | 'gemini'

// Stable client identity (agent_name / connection id) per provider — kept
// independent of the model so swapping the model edits the same connection in
// place instead of orphaning the active one. The 'llama' backend is Ollama, so
// its connection is named 'ollama' (the backend id `name` stays 'llama', which
// is what robot_agent.connect.llm's init_llm_client requires).
const PROVIDER_AGENT_NAME: Record<LLMProvider, string> = {
  llama: 'ollama',
  chatgpt: 'chatgpt',
  gemini: 'gemini',
}

interface FormFields {
  type: ClientType
  // ROS
  agentName: string
  connName: string
  dataInterface: string
  isCamera: boolean
  isClient: boolean
  encodeFuncCode: string
  decodeFuncCode: string
  cancelFuncCode: string
  selectedTemplateId: string | null
  // WebRTC / TCP / ZMQ / WebSocket
  host: string
  port: string
  // TCP / ZMQ / WebSocket / HTTP server
  runFuncCode: string
  // WebSocket
  path: string
  secure: boolean
  // HTTP / REST client
  method: string
  token: string
  timeout: string
  // LLM
  provider: LLMProvider
  url: string
  model: string
  apiKey: string
  numCtx: string         // Ollama context window sent with every request
  // SwitchBot Bot (a light switch pusher): BLE address, the place it serves, default light
  mac: string
  loc: string
  locAliases: string     // SwitchBot: other names for the place, comma-separated (세탁실, …)
  isDefault: boolean
  // AI-server connections (vlms / visions / voices): servers in fallback order
  servers: ServerRow[]
  cooldown: string       // s a failed / slow server is skipped (default 60)
}

const DEFAULT_FORM: FormFields = {
  type: 'ros_service',
  agentName: '', connName: '', dataInterface: '', isCamera: false, isClient: true,
  encodeFuncCode: '', decodeFuncCode: '', cancelFuncCode: '', selectedTemplateId: null,
  host: '192.168.1.10', port: '8443',
  runFuncCode: '',
  path: '/', secure: false,
  method: 'POST', token: '', timeout: '',
  provider: 'llama', url: 'http://localhost:11434', model: '', apiKey: '', numCtx: '',
  mac: '', loc: '', locAliases: '', isDefault: false,
  servers: [], cooldown: '',
}

export interface ActiveTarget { robot: string; url: string; location: string; host: string }

interface Props {
  onClientsChange: (clients: ClientEntry[]) => void
  onAgentConnect?: () => void
  onActiveChange?: (t: ActiveTarget) => void      // the robot / site this tab drives (shown by the Cameras / Map tabs)
  onFleetChosen?: (name: string) => void          // a fleet was picked in the robot / fleet drop-down (the Fleet tab opens)
  switchRef?: React.MutableRefObject<((name: string) => Promise<void>) | null>   // the page's tab-row drop-down switches the robot through this
  marks?: Record<string, SessionMark>           // robots whose session in this tab is not idle, by option value: the drop-down shows a running mark
}

function getHead(name: string): string {
  return name.replace(/^\//, '').split(/[/_]/)[0] || name
}

function groupItems(items: [string, string][]): { head: string; entries: [string, string][] }[] {
  const map = new Map<string, [string, string][]>()
  for (const item of items) {
    const head = getHead(item[0])
    if (!map.has(head)) map.set(head, [])
    map.get(head)!.push(item)
  }
  return Array.from(map.entries()).map(([head, entries]) => ({ head, entries }))
}

// warmup_servers' result per kind (kcare skills/warmup.py)
interface WarmKind {
  level: 'ok' | 'warn' | 'error'
  servers: { connection: string; idx: number; label: string; primary: boolean; ok: boolean; sec: number; error: string }[]
}
// The small square-ish buttons of the picker rows (add / edit / delete / warm up): an icon, the meaning is in title + aria-label.
const ICON_BTN = 'px-2 py-1 text-xs rounded leading-none whitespace-nowrap shrink-0'   // icon buttons keep their size; the select next to them shrinks

export default function DevicePanel({ onClientsChange, onAgentConnect, onActiveChange, onFleetChosen, switchRef, marks }: Props) {
  const [clients, setClients]   = useState<ClientEntry[]>([])
  const [rosData, setRosData]   = useState<RosScanResult | null>(null)
  const [scanning, setScanning] = useState(false)
  const [pinging, setPinging]   = useState(false)
  // 🔥 Warm up: the warmup_servers skill loads the models on Whisper / Ollama / visionserve
  const [warming, setWarming]   = useState(false)
  // the result per kind (VLMs / Visions / Voices): its own colour, n of m servers ready, what failed
  const [warmMsg, setWarmMsg]   = useState<{ level: 'ok' | 'warn' | 'error'; text: string; kinds?: Record<string, WarmKind>; asked?: string[] } | null>(null)
  // which kinds the 🔥 button warms (the drop-down beside it); the default and the saved choice are set after mount so the first render matches the server's
  const [warmKinds, setWarmKinds] = useState<string[]>(WARM_KINDS_DEFAULT)
  useEffect(() => { setWarmKinds(readWarmKinds()) }, [])
  // the result cards: the kinds that were asked for (a kind with no server shows "—"), else the ones the reply has
  const shownKinds = WARM_KIND_LIST.filter(([id]) => (warmMsg?.asked ? warmMsg.asked.includes(id) : !!warmMsg?.kinds?.[id]))
  const pickWarmKind = (id: string) => { const next = toggleWarmKind(warmKinds, id); setWarmKinds(next); writeWarmKinds(next) }
  const [showAdd, setShowAdd]   = useState(false)
  const [editId, setEditId]     = useState<string | null>(null)
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())
  const [quickPending, setQuickPending] = useState<{
    connName: string
    type: 'ros_service' | 'ros_topic' | 'ros_action'
    iface: string
    agentName: string
    isCamera: boolean
    isClient: boolean
    encodeFuncCode: string
    decodeFuncCode: string
    cancelFuncCode: string
    selectedTemplateId: string | null
  } | null>(null)
  const [form, setForm] = useState<FormFields>(DEFAULT_FORM)
  const [formError, setFormError] = useState<string | null>(null)
  // The last save WAS made but its server does not answer (Ollama without the model, a Whisper that is down): shown after the form closes.
  const [saveWarning, setSaveWarning] = useState<string | null>(null)
  const [apiKeysSaved, setApiKeysSaved] = useState<Record<string, boolean>>({})

  // Robot registry (multi-robot)
  const [robots, setRobots]               = useState<Robot[]>([])
  const [activeRobot, setActiveRobotState] = useState<string>('')
  const [robotEditor, setRobotEditor]     = useState<
    { mode: 'add' } | { mode: 'edit'; original: string } | null
  >(null)
  const fl = useFleets(onFleetChosen)   // the fleets, in the same drop-down as the robots (docs/features/fleet.md)
  const [robotNameInput, setRobotNameInput] = useState('')
  const [robotUrlInput,  setRobotUrlInput]  = useState('')
  const [robotEditorError, setRobotEditorError] = useState<string | null>(null)
  const [agentStatus, setAgentStatus] = useState<{ ok: boolean; skills: number; error?: string } | null>(null)
  // the last pick that did not answer; kept apart from agentStatus, which the reconnect to the kept robot resets
  const [failedPick, setFailedPick] = useState<FailedPick | null>(null)
  const [connSearch, setConnSearch] = useState('')
  const [rosSearch, setRosSearch] = useState('')
  const [rosOpen, setRosOpen] = useState(false)
  const [connOpen, setConnOpen] = useState(false)   // folded on load; the search box stays visible

  // Location config profiles (per-robot, server-side)
  const [locations, setLocations]         = useState<string[]>([])
  const [activeLocation, setActiveLocation] = useState<string>('')
  const [locBusy, setLocBusy]             = useState(false)
  const [locError, setLocError]           = useState<string | null>(null)
  const [locEditor, setLocEditor]         = useState<
    { mode: 'add' } | { mode: 'rename'; original: string } | null
  >(null)
  const [locNameInput, setLocNameInput]   = useState('')
  const [locCopyFrom,  setLocCopyFrom]    = useState('')
  // Other live machines sharing this robot's configs folder, and their site.
  const [locOthers, setLocOthers]         = useState<NonNullable<LocationsInfo['others']>>([])
  const [locHost, setLocHost]             = useState('')

  const reloadRobots = useCallback(() => {
    setRobots(api.listRobots())
    setActiveRobotState(api.getActiveRobotName() ?? '')
  }, [])

  const reloadLocations = useCallback(async () => {
    try {
      const { locations: locs, active, others, host } = await api.listLocations()
      setLocations(locs)
      setActiveLocation(active)
      setLocOthers(others ?? [])
      setLocHost(host ?? '')
    } catch {
      setLocations([])
      setActiveLocation('')
      setLocOthers([])
    }
  }, [])

  // The other machines come and go: refresh who is on which site.
  useEffect(() => {
    const t = setInterval(() => {
      api.listLocations().then(r => setLocOthers(r.others ?? [])).catch(() => {})
    }, 30000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    onActiveChange?.({ robot: activeRobot, url: robots.find(r => r.name === activeRobot)?.url ?? '',
                       location: activeLocation, host: locHost })
  }, [activeRobot, robots, activeLocation, locHost, onActiveChange])
  const locUsers = (loc: string) => locOthers.filter(o => o.location === loc && !o.clash).map(o => o.host)
  const locClash = locOthers.find(o => o.clash)

  useEffect(() => {
    reloadRobots()
    void reloadLocations()
    api.getApiKeys().then(setApiKeysSaved).catch(() => {})
  }, [reloadRobots, reloadLocations])

  const connectActiveRobot = async () => {
    setAgentStatus(null)
    try {
      const skills = await api.listSkills()
      setAgentStatus({ ok: true, skills: skills.length })
      onAgentConnect?.()
      await refresh()
      await reloadLocations()
      return true
    } catch {
      setAgentStatus({ ok: false, skills: 0, error: 'Unreachable' })
      return false
    }
  }

  // There is no Connect button: the panel connects when it opens, a robot pick connects (switchActiveRobot), and while the active
  // robot does not answer it tries again every 5 s, so a robot that comes up later is picked up without a click or a refresh.
  useEffect(() => { if (api.getActiveRobotName()) void connectActiveRobot() }, [])        // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!activeRobot || !agentStatus || agentStatus.ok) return
    const t = setTimeout(() => { void connectActiveRobot() }, 5000)
    return () => clearTimeout(t)
  }, [activeRobot, agentStatus])                                                            // eslint-disable-line react-hooks/exhaustive-deps

  // Switch active robot transactionally: commit to localStorage only if the
  // target is reachable. On failure, roll back to whatever was active before
  // so the rest of the UI (devices, skills, camera) keeps pointing at a robot
  // that actually answers.
  const switchActiveRobot = async (name: string) => {
    const previous = api.getActiveRobotName() ?? ''
    if (name === previous) return
    setFailedPick(null)                      // a new pick: the old failure no longer applies
    setClients([]); onClientsChange([])      // the old robot's cameras and devices are not shown (or opened) for the new one
    api.setActiveRobot(name)
    setActiveRobotState(name)
    setAgentStatus(null)
    const ok = await connectActiveRobot()
    if (!ok) {
      api.setActiveRobot(previous)
      setActiveRobotState(previous)
      setAgentStatus({ ok: false, skills: 0, error: unreachableMessage(name, previous) })
      setFailedPick({ name, previous })      // stays after the reconnect below: the panel offers Edit / Remove for it
      if (previous) void connectActiveRobot()  // restore badge + clients
    }
  }
  useEffect(() => { if (switchRef) { switchRef.current = switchActiveRobot; return () => { if (switchRef.current === switchActiveRobot) switchRef.current = null } } })

  const openAddRobot = () => {
    setRobotEditor({ mode: 'add' })
    setRobotNameInput('')
    setRobotUrlInput(`http://${typeof window !== 'undefined' ? window.location.hostname : 'localhost'}:8001`)
    setRobotEditorError(null)
  }

  // Edit a robot by name: the active one (the ✎ button) or one that did not answer (the failed-switch line)
  const editRobot = (name: string) => {
    const r = robots.find(x => x.name === name)
    if (!r) return
    setRobotEditor({ mode: 'edit', original: r.name })
    setRobotNameInput(r.name)
    setRobotUrlInput(r.url)
    setRobotEditorError(null)
  }
  const openEditRobot = () => editRobot(activeRobot)   // the button handler: no argument, so a click event is never taken for a name

  const closeRobotEditor = () => {
    setRobotEditor(null)
    setRobotEditorError(null)
  }

  const saveRobotEditor = () => {
    if (!robotEditor) return
    const res = robotEditor.mode === 'add'
      ? api.addRobot(robotNameInput, robotUrlInput)
      : api.updateRobot(robotEditor.original, robotNameInput, robotUrlInput)
    if (!res.ok) {
      setRobotEditorError(res.error ?? 'Could not save')
      return
    }
    if (robotEditor.mode === 'add') api.setActiveRobot(robotNameInput.trim())
    else if (robotEditor.original !== robotNameInput.trim()) { followRobot(robotEditor.original, robotNameInput.trim()); fl.reload() }
    fl.clear()
    reloadRobots()
    closeRobotEditor()
    setFailedPick(null)                      // the address or name changed: the old "unreachable" note is stale
    void connectActiveRobot()
  }

  // Remove a robot by name: the active one (the 🗑 button) or one that did not answer (the failed-switch line)
  const removeRobot = (name: string) => {
    if (!name) return
    const used = fleetsUsing(fl.fleets, name)
    const warn = used.length ? `\n\nIt is a member of ${used.map(n => `"${n}"`).join(', ')}: it will be removed from ${used.length > 1 ? 'those fleets' : 'that fleet'} (save the fleet to update its manager).` : ''
    const busy = marks?.[robotKey(name)] ? '\n\nIts running command will be cancelled.' : ''
    if (!confirm(`Remove robot "${name}"?${warn}${busy}`)) return
    api.removeRobot(name)
    forgetRobot(name)
    fl.reload()
    reloadRobots()
    setAgentStatus(null)
    setFailedPick(null)
  }
  const removeActiveRobot = () => removeRobot(activeRobot)   // the button handler: no argument, so a click event is never taken for a name
  const failedRobot = failedRobotToManage(failedPick, robots, activeRobot)   // a picked robot that did not answer, still in the list

  // ── Location config profiles ────────────────────────────────
  // Switching is a backend hot-reload: it tears down the current device
  // connections and reconnects from the chosen site's connections.json +
  // global configs, so we refresh the device list right after.
  const switchLocation = async (name: string) => {
    if (!name || name === activeLocation) return
    setLocBusy(true)
    setLocError(null)
    try {
      const res = await api.activateLocation(name)
      setLocations(res.locations)
      setActiveLocation(res.active)
      setLocOthers(res.others ?? [])
      onAgentConnect?.()
      await refresh()
    } catch (e) {
      setLocError(e instanceof Error ? e.message : 'Switch failed')
      void reloadLocations()
    } finally {
      setLocBusy(false)
    }
  }

  const openAddLocation = () => {
    setLocEditor({ mode: 'add' })
    setLocNameInput('')
    setLocCopyFrom(activeLocation || 'default')
    setLocError(null)
  }

  const openRenameLocation = () => {
    if (!activeLocation) return
    setLocEditor({ mode: 'rename', original: activeLocation })
    setLocNameInput(activeLocation)
    setLocError(null)
  }

  const closeLocEditor = () => {
    setLocEditor(null)
    setLocError(null)
  }

  const saveLocEditor = async () => {
    if (!locEditor) return
    const name = locNameInput.trim()
    if (!name) { setLocError('Name is required'); return }
    setLocBusy(true)
    setLocError(null)
    try {
      if (locEditor.mode === 'add') {
        const res = await api.createLocation(name, locCopyFrom || undefined)
        setLocations(res.locations)
        closeLocEditor()
        await switchLocation(name)   // activate the new site for convenience
      } else {
        const res = await api.renameLocation(locEditor.original, name)
        setLocations(res.locations)
        setActiveLocation(res.active)
        setLocOthers(res.others ?? [])
        closeLocEditor()
      }
    } catch (e) {
      setLocError(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setLocBusy(false)
    }
  }

  const removeLocation = async () => {
    const target = activeLocation
    if (!target) return
    if (target === 'default') { setLocError('Cannot delete the default location'); return }
    if (!confirm(`Delete location "${target}"? This removes its connections and global configs.`)) return
    setLocBusy(true)
    setLocError(null)
    try {
      // The backend refuses to delete the active site, so fall back to
      // 'default' first (also hot-reloads devices), then delete.
      // BACKEND-WORKAROUND(delete-active-location)
      await api.activateLocation('default')
      setActiveLocation('default')
      const res = await api.deleteLocation(target)
      setLocations(res.locations)
      setActiveLocation(res.active)
      onAgentConnect?.()
      await refresh()
    } catch (e) {
      setLocError(e instanceof Error ? e.message : 'Delete failed')
      void reloadLocations()
    } finally {
      setLocBusy(false)
    }
  }

  const refresh = useCallback(async () => {
    const data: ClientEntry[] = await api.listClients()
    setClients(data)
    onClientsChange(data)
  }, [onClientsChange])

  // Status (probes, cached 5 s by the backend), then the AI servers' state that probe left.
  const pollStatus = useCallback(async (fresh = false) => {
    const status = await api.getStatus(fresh)
    const servers = await api.getServers()
    setClients(prev => {
      const next = prev.map(c => ({ ...c, connected: status[c.id] ?? c.connected, servers: servers[c.id] ?? c.servers }))
      onClientsChange(next)
      return next
    })
  }, [onClientsChange])

  // Poll status every 10s
  useEffect(() => {
    refresh()
    const id = setInterval(() => { void pollStatus() }, 10_000)
    return () => clearInterval(id)
  }, [refresh, pollStatus])

  const warmUp = async () => {
    if (warmKinds.length === 0) return                   // nothing ticked: nothing to warm
    setWarming(true)
    setWarmMsg(null)
    try {
      const r = await api.runSkill('warmup_servers', { kinds: warmKinds })   // only the ticked kinds are loaded
      const level = (r.level === 'ok' || r.level === 'warn' || r.level === 'error')
        ? r.level as 'ok' | 'warn' | 'error' : (r.isdone ? 'ok' : 'error')
      setWarmMsg({ level, text: String(r.msg ?? (r.isdone ? 'warmed up' : 'warm-up failed')), asked: warmKinds,
                   kinds: (r.kinds && typeof r.kinds === 'object') ? r.kinds as Record<string, WarmKind> : undefined })
      void pollStatus()
    } catch (e) {
      setWarmMsg({ level: 'error', text: `warm-up failed: ${e instanceof Error ? e.message : String(e)}` })
    } finally {
      setWarming(false)
    }
  }

  const pingAll = async () => {
    setPinging(true)
    try {
      await pollStatus(true)
    } finally {
      setPinging(false)
    }
  }

  const scanRos = async () => {
    setScanning(true)
    try {
      setRosData(await api.scanRos())
      setRosOpen(true)
    } finally { setScanning(false) }
  }

  const quickConnect = async (connName: string, type: 'ros_service' | 'ros_topic' | 'ros_action', dataInterface: string) => {
    setQuickPending({
      connName, type, iface: dataInterface, agentName: '',
      isCamera: false, isClient: true,
      encodeFuncCode: '', decodeFuncCode: '',
      cancelFuncCode: type === 'ros_action' ? DEFAULT_CANCEL_FUNC : '',
      selectedTemplateId: null,
    })
  }

  const confirmQuickConnect = async () => {
    if (!quickPending) return
    const { connName, type, iface, agentName, isCamera, isClient,
            encodeFuncCode, decodeFuncCode, cancelFuncCode } = quickPending
    const resolvedAgent = agentName.trim() || connName
    await api.addClient(type, resolvedAgent, {
      conn_name: connName,
      agent_name: resolvedAgent,
      conn_type: type,
      data_interface: iface,
      is_client: isClient,
      ...(isCamera && { is_camera: true }),
      ...(encodeFuncCode.trim() && { encode_func: encodeFuncCode.trim() }),
      ...(decodeFuncCode.trim() && { decode_func: decodeFuncCode.trim() }),
      ...(type === 'ros_action' && cancelFuncCode.trim() && { cancel_func: cancelFuncCode.trim() }),
    })
    setQuickPending(null)
    await refresh()
  }

  // Make a SwitchBot the default light; the backend clears the others' flag.
  const setSwitchbotDefault = async (c: ClientEntry) => {
    await api.updateClient(c.id, c.name, { ...(c.config ?? {}), default: true }).catch(() => {})
    await refresh()
  }

  const handleTypeChange = (type: ClientType) => {
    setForm(f => isPool(type)
      ? { ...f, type, servers: f.type === type && f.servers.length ? f.servers : defaultRows(type) }
      : type === 'visionserve'
      ? { ...f, type, url: 'http://localhost:11435', model: f.model || 'rf-detr' }
      : type === 'stt'
      ? { ...f, type, url: 'http://192.168.0.6:8000', model: 'deepdml/faster-whisper-large-v3-turbo-ct2' }
      // Actions get the cancel sample to start from; an existing connection
      // being edited keeps whatever it already has.
      : type === 'ros_action' && !f.cancelFuncCode.trim()
        ? { ...f, type, cancelFuncCode: DEFAULT_CANCEL_FUNC }
        : { ...f, type })
  }

  const buildConfig = (f: FormFields): Record<string, unknown> => {
    if (f.type === 'ros_service' || f.type === 'ros_topic' || f.type === 'ros_action') {
      const cfg: Record<string, unknown> = {
        conn_name: f.connName,
        conn_type: f.type,
        is_client: f.isClient,
      }
      if (f.agentName.trim()) cfg.agent_name = f.agentName.trim()
      if (f.dataInterface.trim()) cfg.data_interface = f.dataInterface.trim()
      if (f.isCamera) cfg.is_camera = true
      if (f.encodeFuncCode.trim()) cfg.encode_func = f.encodeFuncCode.trim()
      if (f.decodeFuncCode.trim()) cfg.decode_func = f.decodeFuncCode.trim()
      // Actions only: replaces the default cancel (goal handles + CANCEL_ALL
      // on <conn_name>/_action/cancel_goal).
      if (f.type === 'ros_action' && f.cancelFuncCode.trim()) cfg.cancel_func = f.cancelFuncCode.trim()
      return cfg
    }
    if (f.type === 'webrtc') {
      const cfg: Record<string, unknown> = { host: f.host, port: parseInt(f.port) || 8443 }
      if (f.agentName.trim()) cfg.agent_name = f.agentName.trim()
      if (f.isCamera) cfg.is_camera = true
      return cfg
    }
    if (f.type === 'tcp') {
      const cfg: Record<string, unknown> = {
        host: f.host,
        port: parseInt(f.port) || 8888,
        is_client: f.isClient,
      }
      if (f.agentName.trim()) cfg.agent_name = f.agentName.trim()
      if (!f.isClient && f.runFuncCode.trim()) cfg.run_func = f.runFuncCode.trim()
      return cfg
    }
    if (f.type === 'zmq') {
      const cfg: Record<string, unknown> = {
        host: f.host,
        port: parseInt(f.port) || 8888,
        is_client: f.isClient,
      }
      if (f.agentName.trim()) cfg.agent_name = f.agentName.trim()
      if (f.isClient && f.timeout.trim()) cfg.timeout = parseInt(f.timeout)
      if (!f.isClient && f.runFuncCode.trim()) cfg.run_func = f.runFuncCode.trim()
      return cfg
    }
    if (f.type === 'websocket') {
      const cfg: Record<string, unknown> = {
        host: f.host,
        port: parseInt(f.port) || 8888,
        is_client: f.isClient,
      }
      if (f.agentName.trim()) cfg.agent_name = f.agentName.trim()
      if (f.path.trim()) cfg.path = f.path.trim()
      if (f.isClient && f.secure) cfg.secure = true
      if (f.isClient && f.timeout.trim()) cfg.timeout = parseFloat(f.timeout)
      if (!f.isClient && f.runFuncCode.trim()) cfg.run_func = f.runFuncCode.trim()
      return cfg
    }
    if (f.type === 'http') {
      if (f.isClient) {
        const cfg: Record<string, unknown> = { is_client: true, url: f.url }
        if (f.agentName.trim()) cfg.agent_name = f.agentName.trim()
        if (f.method.trim()) cfg.method = f.method.trim().toUpperCase()
        if (f.token.trim()) cfg.token = f.token.trim()
        if (f.timeout.trim()) cfg.timeout = parseFloat(f.timeout)
        return cfg
      }
      const cfg: Record<string, unknown> = {
        is_client: false,
        host: f.host,
        port: parseInt(f.port) || 8888,
      }
      if (f.agentName.trim()) cfg.agent_name = f.agentName.trim()
      if (f.path.trim()) cfg.path = f.path.trim()
      if (f.runFuncCode.trim()) cfg.run_func = f.runFuncCode.trim()
      return cfg
    }
    if (f.type === 'visionserve') {
      const cfg: Record<string, unknown> = {
        is_client: true,
        url: f.url,
        model: f.model.trim() || 'rf-detr',
      }
      if (f.agentName.trim()) cfg.agent_name = f.agentName.trim()
      if (f.timeout.trim()) cfg.timeout = parseFloat(f.timeout)
      return cfg
    }
    if (f.type === 'stt') {
      // Whisper behind an OpenAI-compatible API (speaches); the HRI skills use
      // it for the robot's mic and, with HRI_CONFIGS.dashboard_stt='whisper',
      // for the dashboard's.
      const cfg: Record<string, unknown> = { agent_name: f.agentName.trim() || 'whisper', url: f.url.trim() }
      if (f.model.trim()) cfg.model = f.model.trim()
      if (f.timeout.trim()) cfg.timeout = parseFloat(f.timeout)
      return cfg
    }
    if (isPool(f.type)) {
      const cfg: Record<string, unknown> = {
        agent_name: f.agentName.trim() || KIND_DEFAULT_NAME[f.type],
        servers: rowsToConfig(f.type, f.servers),
      }
      if (parseFloat(f.cooldown) > 0) cfg.cooldown_sec = parseFloat(f.cooldown)
      // The planner uses the active vlms / llm connection; keep the flag across an edit.
      if (f.type === 'vlms' && editId && clients.find(c => c.id === editId)?.is_active) cfg.is_active = true
      return cfg
    }
    if (f.type === 'switchbot') {
      // turn_light::loc='<loc>' picks this light; `default` is the one used without loc.
      return { agent_name: f.agentName.trim() || switchbotId(f.loc), mac: f.mac.trim().toUpperCase(),
               loc: f.loc.trim(), default: f.isDefault,
               aliases: f.locAliases.split(',').map(s => s.trim()).filter(Boolean) }
    }
    // llm — the backend reads `name` as the backend id (must stay 'llama' etc.).
    // agent_name is the stable connection identity, decoupled from the model so
    // changing the model updates this same connection instead of creating a new
    // one (which would drop the active flag → planner falls back to a stale llm).
    // The connection name is free (e.g. 'task_planner' — the active one plans —
    // or 'vlm', which the qa skill reads); blank keeps the per-provider default.
    const cfg: Record<string, unknown> = { name: f.provider, agent_name: f.agentName.trim() || PROVIDER_AGENT_NAME[f.provider] }
    if (f.provider === 'llama') cfg.url = f.url
    if (f.model.trim()) cfg.model = f.model.trim()
    if (f.provider === 'llama' && parseInt(f.numCtx) > 0) cfg.num_ctx = parseInt(f.numCtx)
    // Preserve the active flag across an edit (a rebuilt entry loses it otherwise).
    if (editId && clients.find(c => c.id === editId)?.is_active) cfg.is_active = true
    return cfg
  }

  const submitForm = async () => {
    if (isPool(form.type)) {
      const err = rowsError(form.type, form.servers)
      if (err) { setFormError(err); return }
      // Cloud keys go to the site's .env (POST /agent/api-key), never into connections.json.
      for (const r of form.servers) {
        if (form.type === 'vlms' && r.provider !== 'ollama' && r.apiKey.trim()) {
          await api.setApiKey(r.provider, r.apiKey.trim())
          setApiKeysSaved(prev => ({ ...prev, [r.provider]: true }))
        }
        if (form.type === 'voices' && r.needsKey && r.apiKey.trim()) {      // WHISPER_API_KEY
          await api.setApiKey('whisper', r.apiKey.trim())
          setApiKeysSaved(prev => ({ ...prev, whisper: true }))
        }
      }
    }
    // Save API key separately if provided
    if ((form.type === 'llm') && form.apiKey.trim() &&
        (form.provider === 'chatgpt' || form.provider === 'gemini')) {
      await api.setApiKey(form.provider, form.apiKey.trim())
      setApiKeysSaved(prev => ({ ...prev, [form.provider]: true }))
    }

    const config = buildConfig(form)
    const agentName = isPool(form.type)
      ? (form.agentName.trim() || KIND_DEFAULT_NAME[form.type])
      : form.type === 'llm'
      ? (form.agentName.trim() || PROVIDER_AGENT_NAME[form.provider])
      : form.type === 'visionserve'
      ? (form.agentName.trim() || form.model.trim() || form.url)
      : form.type === 'switchbot'
      ? (form.agentName.trim() || switchbotId(form.loc))
      : form.type === 'stt'
      ? (form.agentName.trim() || 'whisper')
      : (form.agentName.trim() || form.connName.trim() ||
         (form.type === 'http' && form.isClient ? form.url : form.host))

    let result: { id: string; error: string; warning?: string }
    setSaveWarning(null)                                  // a new save starts without the old warning
    try {
      result = editId
        ? await api.updateClient(editId, agentName, config)
        : await api.addClient(form.type, agentName, config)
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e))
      return
    }
    if (result?.error) {
      setFormError(result.error)
      return
    }
    setFormError(null)
    setSaveWarning(result?.warning ? `Saved, but: ${result.warning}` : null)   // saved anyway; tell the operator what is wrong
    setEditId(null)
    setShowAdd(false)
    setForm(DEFAULT_FORM)
    await refresh()
  }

  const startEdit = (c: ClientEntry) => {
    const cfg = c.config as Record<string, unknown>
    const f: FormFields = { ...DEFAULT_FORM, type: c.type }
    if (c.type === 'ros_service' || c.type === 'ros_topic' || c.type === 'ros_action') {
      f.connName        = String(cfg.conn_name ?? '')
      f.agentName       = String(cfg.agent_name ?? '')
      f.dataInterface   = String(cfg.data_interface ?? '')
      f.isCamera        = Boolean(cfg.is_camera)
      f.isClient        = cfg.is_client !== false
      f.encodeFuncCode  = String(cfg.encode_func ?? '')
      f.decodeFuncCode  = String(cfg.decode_func ?? '')
      f.cancelFuncCode  = String(cfg.cancel_func ?? '')
    } else if (c.type === 'webrtc') {
      f.host      = String(cfg.host ?? '')
      f.port      = String(cfg.port ?? '8443')
      f.agentName = c.name
      f.isCamera  = Boolean(cfg.is_camera)
    } else if (c.type === 'tcp') {
      f.host        = String(cfg.host ?? 'localhost')
      f.port        = String(cfg.port ?? '8888')
      f.agentName   = String(cfg.agent_name ?? c.name)
      f.isClient    = cfg.is_client !== false
      f.runFuncCode = String(cfg.run_func ?? '')
    } else if (c.type === 'zmq') {
      f.host        = String(cfg.host ?? 'localhost')
      f.port        = String(cfg.port ?? '8888')
      f.agentName   = String(cfg.agent_name ?? c.name)
      f.isClient    = cfg.is_client !== false
      f.timeout     = cfg.timeout != null ? String(cfg.timeout) : ''
      f.runFuncCode = String(cfg.run_func ?? '')
    } else if (c.type === 'websocket') {
      f.host        = String(cfg.host ?? 'localhost')
      f.port        = String(cfg.port ?? '8888')
      f.agentName   = String(cfg.agent_name ?? c.name)
      f.isClient    = cfg.is_client !== false
      f.path        = String(cfg.path ?? '/')
      f.secure      = Boolean(cfg.secure)
      f.timeout     = cfg.timeout != null ? String(cfg.timeout) : ''
      f.runFuncCode = String(cfg.run_func ?? '')
    } else if (c.type === 'http') {
      f.isClient    = cfg.is_client !== false
      f.agentName   = String(cfg.agent_name ?? c.name)
      f.url         = String(cfg.url ?? '')
      f.method      = String(cfg.method ?? 'POST')
      f.token       = String(cfg.token ?? '')
      f.timeout     = cfg.timeout != null ? String(cfg.timeout) : ''
      f.host        = String(cfg.host ?? '0.0.0.0')
      f.port        = String(cfg.port ?? '8888')
      f.path        = String(cfg.path ?? '/run')
      f.runFuncCode = String(cfg.run_func ?? '')
    } else if (isPool(c.type)) {
      f.agentName = String(cfg.agent_name ?? c.id)
      f.servers   = rowsFromConfig(cfg)
      f.cooldown  = cfg.cooldown_sec != null ? String(cfg.cooldown_sec) : ''
    } else if (c.type === 'stt') {
      f.agentName = String(cfg.agent_name ?? c.id)
      f.url       = String(cfg.url ?? '')
      f.model     = String(cfg.model ?? '')
      f.timeout   = cfg.timeout != null ? String(cfg.timeout) : ''
    } else if (c.type === 'switchbot') {
      f.agentName = String(cfg.agent_name ?? c.id)
      f.mac       = String(cfg.mac ?? '')
      f.loc       = String(cfg.loc ?? c.name)
      f.isDefault = cfg.default === true
      f.locAliases = Array.isArray(cfg.aliases) ? (cfg.aliases as string[]).join(', ') : ''
    } else if (c.type === 'visionserve') {
      f.agentName = String(cfg.agent_name ?? c.name)
      f.url       = String(cfg.url ?? 'http://localhost:11435')
      f.model     = String(cfg.model ?? 'rf-detr')
      f.timeout   = cfg.timeout != null ? String(cfg.timeout) : ''
    } else {
      f.provider  = (cfg.name as LLMProvider) ?? (cfg.provider as LLMProvider) ?? 'llama'
      f.agentName = String(cfg.agent_name ?? c.id)
      f.url       = String(cfg.url ?? '')
      f.model     = String(cfg.model ?? '')
      f.numCtx    = cfg.num_ctx != null ? String(cfg.num_ctx) : ''
    }
    setForm(f)
    setEditId(c.id)
    setShowAdd(true)
  }

  const cancelForm = () => {
    setShowAdd(false)
    setEditId(null)
    setForm(DEFAULT_FORM)
    setFormError(null)
  }

  const remove = async (id: string) => {
    await api.deleteClient(id)
    await refresh()
  }

  const setActive = async (id: string) => {
    await api.setActiveLlm(id)
    await refresh()
  }

  return (
    <div className="flex flex-col gap-3">

      {/* Robot Agent — multi-robot picker */}
      <div className="flex flex-col gap-1.5 pb-3 border-b border-gray-200">
        <div className="flex items-center gap-2 min-w-0">{/* min-w-0: the row may shrink with the panel instead of pushing the address out */}
          <span className="text-xs font-medium text-gray-700 shrink-0">Robot Agent</span>
          {agentStatus && (
            <span title={agentStatus.ok ? '' : (agentStatus.error ?? '')} className={`text-[10px] px-1.5 py-0.5 rounded border whitespace-nowrap truncate min-w-0 ${
              agentStatus.ok
                ? 'bg-green-50 text-green-700 border-green-200'
                : 'bg-red-50 text-red-600 border-red-200'
            }`}>
              {agentStatus.ok ? `✓ ${agentStatus.skills} skills` : (agentStatus.error ?? 'Unreachable')}
            </span>
          )}
          {activeRobot && (
            <span className="ml-auto text-[10px] text-gray-500 font-mono truncate min-w-0 flex-1 text-right"
              title={robots.find(r => r.name === activeRobot)?.url ?? ''}>
              {robots.find(r => r.name === activeRobot)?.url ?? ''}
            </span>
          )}
        </div>

        {failedRobot && (
          // the robot the user picked did not answer: the panel kept the one in use, and still lets the user fix or drop the failed one
          <div className="flex flex-col gap-1 text-[10px]" data-testid="failed-robot-actions">
            <span className="text-red-600 break-words">{unreachableMessage(failedRobot, failedPick?.previous ?? '')}</span>
            <div className="flex gap-1.5">
              <button onClick={() => editRobot(failedRobot)} className="px-1.5 py-0.5 rounded border border-gray-300 bg-gray-100 hover:bg-gray-200 text-gray-700 whitespace-nowrap"
                title={`Edit "${failedRobot}" (name or address)`}>✎ Edit</button>
              <button onClick={() => removeRobot(failedRobot)} className="px-1.5 py-0.5 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 whitespace-nowrap"
                title={`Remove "${failedRobot}" from the list`}>🗑 Remove</button>
            </div>
          </div>
        )}

        <div className="flex gap-1.5 items-center">
          <select
            value={fl.active ? `fleet:${fl.active}` : `robot:${activeRobot}`}
            onChange={e => {
              const s = parseSelection(e.target.value)
              if (s?.kind === 'fleet') fl.choose(s.name)
              else if (s) { fl.clear(); void switchActiveRobot(s.name) }
            }}
            disabled={robots.length === 0 && fl.fleets.length === 0}
            aria-label="robot or fleet"
            className="flex-1 min-w-0 bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 text-xs disabled:opacity-50"
          >
            {robots.length === 0 && <option value="">(no robots — click Add)</option>}
            {(['Robots', 'Fleets'] as const).map(g => {
              const opts = selectorOptions(robots, fl.fleets).filter(o => o.group === g)
              return opts.length > 0 && (
                <optgroup key={g} label={g}>{opts.map(o => <option key={o.value} value={o.value}>{optionText(o.label, marks?.[o.value] ?? 'idle')}</option>)}</optgroup>
              )
            })}
          </select>
          <button onClick={openAddRobot} className={`${ICON_BTN} bg-gray-200 hover:bg-gray-300 text-gray-700`} title="Add a robot" aria-label="Add a robot">＋</button>
          <button onClick={() => fl.openEditor(null)} className={`${ICON_BTN} bg-gray-200 hover:bg-gray-300 text-gray-700`} title="Add a fleet" aria-label="Add a fleet">👥</button>
          <button onClick={fl.active ? () => fl.openEditor(fl.active) : openEditRobot} disabled={!activeRobot && !fl.active} className={`${ICON_BTN} bg-gray-200 hover:bg-gray-300 disabled:opacity-40 text-gray-700`}
            title={fl.active ? 'Edit the selected fleet' : 'Edit the active robot'} aria-label="Edit the selected robot or fleet">✎</button>
          <button onClick={fl.active ? () => { if (confirm(`Delete fleet "${fl.active}"? Its robots stay in the robot list.`)) fl.remove(fl.active) } : removeActiveRobot} disabled={!activeRobot && !fl.active} className={`${ICON_BTN} bg-red-100 hover:bg-red-200 disabled:opacity-40 text-red-700`}
            title={fl.active ? 'Delete the selected fleet' : 'Remove the active robot'} aria-label="Remove the selected robot or fleet">🗑</button>
        </div>

        {fl.note && !fl.editor && (
          <div className={`text-[10px] ${fl.note.sync.state === 'synced' ? 'text-green-700' : 'text-red-600'}`} data-testid="fleet-sync-note">
            Fleet "{fl.note.fleet}": {fl.note.sync.text}
          </div>
        )}
        {fl.editor && (
          <FleetEditor key={fl.editor.original ?? '+'} robots={robots} fleets={fl.fleets} original={fl.editor.original}
                       onClose={fl.closeEditor} onSaved={fl.setNote} />
        )}

        {robotEditor && (
          <div className="border border-gray-200 rounded p-2 bg-gray-50 flex flex-col gap-1.5">
            <div className="text-[11px] font-medium text-gray-700">
              {robotEditor.mode === 'add' ? 'Add robot' : `Edit "${robotEditor.original}"`}
            </div>
            <input
              value={robotNameInput}
              onChange={e => setRobotNameInput(e.target.value)}
              placeholder="Name (e.g. kcare_lab, kcare_demo)"
              className="bg-white border border-gray-200 rounded px-2 py-1.5 text-xs"
            />
            <input
              value={robotUrlInput}
              onChange={e => setRobotUrlInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') saveRobotEditor() }}
              placeholder="http://192.168.1.10:8001"
              className="bg-white border border-gray-200 rounded px-2 py-1.5 text-xs font-mono"
            />
            {robotEditorError && (
              <div className="text-[10px] text-red-600">{robotEditorError}</div>
            )}
            <div className="flex gap-1.5 justify-end">
              <button
                onClick={closeRobotEditor}
                className="px-2.5 py-1 text-xs bg-gray-200 hover:bg-gray-300 text-gray-700 rounded"
              >
                Cancel
              </button>
              <button
                onClick={saveRobotEditor}
                className="px-2.5 py-1 text-xs bg-blue-600 hover:bg-blue-500 text-white rounded"
              >
                Save
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Location — per-robot config profile (connections + global configs) */}
      <div className="flex flex-col gap-1.5 pb-3 border-b border-gray-200">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-gray-700">Location</span>
          <span className="text-[10px] text-gray-400" title="Each location has its own connections + global configs. Switching hot-reloads the robot.">
            connections + global configs
          </span>
          {locHost && (
            <span className="text-[10px] text-gray-400" title="This backend's host id (ROBOT_AGENT_HOST or hostname): per-machine files are named after it">
              · {locHost}
            </span>
          )}
          {locBusy && <span className="ml-auto text-[10px] text-gray-500">switching…</span>}
        </div>

        <div className="flex gap-1.5 items-center">
          <select
            value={activeLocation}
            onChange={e => void switchLocation(e.target.value)}
            disabled={locBusy || locations.length === 0}
            className="flex-1 bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 text-xs disabled:opacity-50"
          >
            {locations.length === 0 && <option value="">(connect a robot)</option>}
            {locations.map(l => (
              <option key={l} value={l}>
                {l}{l === 'default' ? ' (default)' : ''}{locUsers(l).length ? ` — also on ${locUsers(l).join(', ')}` : ''}
              </option>
            ))}
          </select>
          <button onClick={openAddLocation} disabled={locBusy || locations.length === 0} className={`${ICON_BTN} bg-gray-200 hover:bg-gray-300 disabled:opacity-40 text-gray-700`}
            title="Add a location" aria-label="Add a location">＋</button>
          <button onClick={openRenameLocation} disabled={locBusy || !activeLocation} className={`${ICON_BTN} bg-gray-200 hover:bg-gray-300 disabled:opacity-40 text-gray-700`}
            title="Rename the active location" aria-label="Rename the active location">✎</button>
          <button onClick={() => void removeLocation()} disabled={locBusy || !activeLocation || activeLocation === 'default'} className={`${ICON_BTN} bg-red-100 hover:bg-red-200 disabled:opacity-40 text-red-700`}
            title={activeLocation === 'default' ? 'The default location cannot be deleted' : 'Delete the active location'}
            aria-label="Delete the active location">🗑</button>
        </div>

        {activeLocation && locUsers(activeLocation).length > 0 && (
          <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
            ⚠ {locUsers(activeLocation).join(', ')} {locUsers(activeLocation).length > 1 ? 'are' : 'is'} also
            on <b>{activeLocation}</b>: both robots share its connections and Global Configs (edits are
            merged, not lost). Give each robot its own location.
          </div>
        )}
        {locClash && (
          <div className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1">
            ⚠ Another machine also runs as host <b>{locHost}</b> (location {locClash.location ?? '?'}): its
            active location, Robot State, logs and task runs would mix with this one&apos;s.
            Set <code>ROBOT_AGENT_HOST</code> to a different name on one of them.
          </div>
        )}

        {locEditor && (
          <div className="border border-gray-200 rounded p-2 bg-gray-50 flex flex-col gap-1.5">
            <div className="text-[11px] font-medium text-gray-700">
              {locEditor.mode === 'add' ? 'Add location' : `Rename "${locEditor.original}"`}
            </div>
            <input
              value={locNameInput}
              onChange={e => setLocNameInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void saveLocEditor() }}
              placeholder="Name (e.g. lab_seoul, home_busan)"
              className="bg-white border border-gray-200 rounded px-2 py-1.5 text-xs"
            />
            {locEditor.mode === 'add' && (
              <label className="flex items-center gap-1.5 text-[11px] text-gray-600">
                Copy configs from
                <select
                  value={locCopyFrom}
                  onChange={e => setLocCopyFrom(e.target.value)}
                  className="flex-1 bg-white border border-gray-200 rounded px-2 py-1 text-xs"
                >
                  <option value="">(empty)</option>
                  {locations.map(l => <option key={l} value={l}>{l}</option>)}
                </select>
              </label>
            )}
            {locError && <div className="text-[10px] text-red-600">{locError}</div>}
            <div className="flex gap-1.5 justify-end">
              <button
                onClick={closeLocEditor}
                className="px-2.5 py-1 text-xs bg-gray-200 hover:bg-gray-300 text-gray-700 rounded"
              >
                Cancel
              </button>
              <button
                onClick={() => void saveLocEditor()}
                disabled={locBusy}
                className="px-2.5 py-1 text-xs bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white rounded"
              >
                Save
              </button>
            </div>
          </div>
        )}
        {locError && !locEditor && <div className="text-[10px] text-red-600">{locError}</div>}
      </div>

      {/* Connections panel */}
      <div className="border border-gray-200 rounded">
        {/* Header */}
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 bg-gray-50 rounded-t">
          <button
            onClick={() => setConnOpen(o => !o)}
            className="flex items-center gap-1.5 font-semibold text-gray-800 hover:text-gray-600 text-sm"
          >
            <span className="text-[10px]">{connOpen || connSearch ? '▾' : '▸'}</span>
            Connections
          </button>
          <span className="text-xs text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded border border-gray-200">
            {clients.filter(c => c.connected).length}/{clients.length}
          </span>
          <div className="ml-auto flex gap-1.5 [&>button]:whitespace-nowrap">
            <button
              onClick={warmUp}
              disabled={warming || warmKinds.length === 0}
              className={`${ICON_BTN} bg-orange-500 hover:bg-orange-400 disabled:opacity-40 text-white`}
              title="Warm up: load the models on the ticked AI servers (drop-down on the right), so the first answer is not slow. Green: the main servers work · amber: a fallback does · red: no server of a kind works"
              aria-label="Warm up servers"
            >
              {warming ? '…' : '🔥'}
            </button>
            {/* which kinds the 🔥 button warms; remembered. Default: Visions only */}
            <PopoverButton testId="warm-kinds" title="Choose what Warm up loads"
              buttonClass="px-1 py-1 text-xs rounded leading-none bg-orange-100 hover:bg-orange-200 text-orange-700 border border-orange-300"
              label={<span aria-label="Choose what Warm up loads">▾ {warmKinds.length}</span>} panelClass="w-40">
              {() => (
                <div className="flex flex-col gap-0.5 text-xs">
                  <div className="px-1.5 pb-1 text-[10px] text-gray-400">Warm up loads</div>
                  {WARM_KIND_LIST.map(([id, name]) => (
                    <label key={id} className="flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-gray-50 cursor-pointer text-gray-700">
                      <input type="checkbox" className="accent-orange-500" checked={warmKinds.includes(id)} onChange={() => pickWarmKind(id)} />
                      {name}
                    </label>
                  ))}
                </div>
              )}
            </PopoverButton>
            <button
              onClick={pingAll}
              disabled={pinging}
              className="px-2 py-1 text-xs bg-green-600 hover:bg-green-500 disabled:opacity-40 text-white rounded"
              title="Ping all connections now"
            >
              {pinging ? '…' : 'Ping'}
            </button>
            <button
              onClick={scanRos}
              disabled={scanning}
              className="px-2 py-1 text-xs bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white rounded"
              title="Scan ROS: discover the ROS 2 endpoints on the robot"
            >
              {scanning ? '…' : 'Scan'}
            </button>
            <button
              onClick={() => { setShowAdd(!showAdd); setEditId(null); setConnOpen(true) }}
              className={`${ICON_BTN} bg-gray-200 hover:bg-gray-300 text-gray-700`}
              title="Add a connection" aria-label="Add a connection"
            >
              ＋
            </button>
          </div>
        </div>

      {warmMsg && (
        <div className="mx-2 mt-2 flex items-start gap-1">
          {warmMsg.kinds && Object.keys(warmMsg.kinds).length > 0 ? (
            <div className="flex-1 grid gap-1" style={{ gridTemplateColumns: `repeat(${Math.min(3, Math.max(1, shownKinds.length))}, minmax(0, 1fr))` }}>
              {shownKinds.map(([kind, name]) => {
                const k = warmMsg.kinds?.[kind]
                const lv = k?.level
                const ok = k ? k.servers.filter(x => x.ok).length : 0
                const bad = k ? k.servers.filter(x => !x.ok) : []
                return (
                  <div key={kind}
                    title={k ? k.servers.map(x => `${x.primary ? '★ ' : ''}${x.connection} ${x.label}: ${x.ok ? `ready (${x.sec} s)` : x.error}`).join('\n') : 'no server of this kind'}
                    className={`px-1.5 py-1 rounded border text-[11px] leading-tight ${
                      lv === 'ok' ? 'bg-green-50 border-green-300 text-green-700'
                        : lv === 'warn' ? 'bg-amber-50 border-amber-300 text-amber-700'
                        : lv === 'error' ? 'bg-red-50 border-red-300 text-red-700'
                        : 'bg-gray-50 border-gray-200 text-gray-400'}`}>
                    <div className="flex items-center gap-1 font-medium">
                      <span className={`w-2 h-2 rounded-full flex-shrink-0 ${
                        lv === 'ok' ? 'bg-green-500' : lv === 'warn' ? 'bg-amber-500' : lv === 'error' ? 'bg-red-500' : 'bg-gray-300'}`} />
                      {name}
                    </div>
                    <div>{k ? `${lv === 'ok' ? 'ready' : lv === 'warn' ? 'fallback' : 'failed'} ${ok}/${k.servers.length}` : '—'}</div>
                    {bad.map(x => (
                      <div key={`${x.connection}-${x.idx}`} className="text-[10px] opacity-80 break-words">✖ {x.label}</div>
                    ))}
                  </div>
                )
              })}
            </div>
          ) : (
            <div className={`flex-1 px-2 py-1 rounded border text-[11px] break-words ${
              warmMsg.level === 'ok' ? 'bg-green-50 border-green-200 text-green-700'
                : warmMsg.level === 'warn' ? 'bg-amber-50 border-amber-200 text-amber-700'
                : 'bg-red-50 border-red-200 text-red-700'}`}>
              {warmMsg.level === 'ok' ? '🔥 ' : warmMsg.level === 'warn' ? '⚠ ' : '✖ '}{warmMsg.text}
            </div>
          )}
          <button onClick={() => setWarmMsg(null)} className="text-gray-400 hover:text-gray-600 text-xs" title="Hide">×</button>
        </div>
      )}

      {clients.length > 0 && (
        <div className="px-2 pt-2">
          <PanelSearch value={connSearch} onChange={setConnSearch} placeholder="Search connections…" />
        </div>
      )}

      {(connOpen || connSearch) && (<div className="p-2 flex flex-col gap-2">

      {/* Add/Edit form */}
      {showAdd && (
        <div className="bg-gray-50 border border-gray-200 rounded p-3 flex flex-col gap-2 text-xs">
          {/* Type selector */}
          <select value={form.type} onChange={e => handleTypeChange(e.target.value as ClientType)}
            className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5">
            {[...POOL_KINDS, ...(Object.keys(TYPE_LABELS) as ClientType[]).filter(t =>
                !isPool(t) && (!LEGACY_TYPES.includes(t) || t === form.type))].map(t => (
              <option key={t} value={t}>{TYPE_LABELS[t]}</option>
            ))}
          </select>

          {/* ROS fields */}
          {(form.type === 'ros_service' || form.type === 'ros_topic' || form.type === 'ros_action') && (() => {
            const iface = form.dataInterface.trim()
            const isBuiltin = iface.includes('SendStringData') || iface === ''
            const showEncode = !isBuiltin && (form.type !== 'ros_topic' || !form.isClient)
            const showDecode = !isBuiltin && (form.type !== 'ros_topic' || form.isClient)
            const recs = iface ? recommendTemplates(iface, form.type) : []
            const applyTemplate = (t: RosTemplate) =>
              setForm(f => ({ ...f, selectedTemplateId: t.id, encodeFuncCode: t.encode_func ?? '',
                              decodeFuncCode: t.decode_func ?? '',
                              // Keep the sample already in the box when the
                              // template carries no cancel of its own.
                              cancelFuncCode: t.cancel_func ?? f.cancelFuncCode }))
            return (<>
              <input placeholder="conn_name  e.g. /skill_pick" value={form.connName}
                onChange={e => setForm(f => ({ ...f, connName: e.target.value }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
              <input placeholder="agent_name  (empty = conn_name)" value={form.agentName}
                onChange={e => setForm(f => ({ ...f, agentName: e.target.value }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
              <input placeholder="data_interface  e.g. rosinterfaces/srv/SendStringData" value={form.dataInterface}
                onChange={e => setForm(f => ({ ...f, dataInterface: e.target.value, selectedTemplateId: null }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
              <div className="flex gap-4">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={form.isCamera} className="accent-blue-600"
                    onChange={e => setForm(f => ({ ...f, isCamera: e.target.checked }))} />
                  <span className="text-gray-600">is_camera</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={form.isClient} className="accent-blue-600"
                    onChange={e => setForm(f => ({ ...f, isClient: e.target.checked }))} />
                  <span className="text-gray-600">is_client</span>
                </label>
              </div>
              {iface && isBuiltin && (
                <div className="flex items-center gap-2 bg-green-50 border border-green-200 rounded px-2 py-1.5">
                  <span className="text-green-600">✓</span>
                  <span className="text-green-700">SendStringData — encode/decode built-in</span>
                </div>
              )}
              {recs.length > 0 && !isBuiltin && (
                <div className="flex flex-wrap gap-1">
                  {recs.map(t => (
                    <button key={t.id} title={t.description} onClick={() => applyTemplate(t)}
                      className={`px-2 py-0.5 rounded border text-[11px] transition-colors ${
                        form.selectedTemplateId === t.id
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-gray-50 text-gray-700 border-gray-300 hover:bg-gray-100'
                      }`}>
                      {t.label}
                    </button>
                  ))}
                </div>
              )}
              {showEncode && (
                <div className="flex flex-col gap-1">
                  <span className="text-gray-500">encode_func</span>
                  <textarea value={form.encodeFuncCode} rows={5} spellCheck={false}
                    onChange={e => setForm(f => ({ ...f, encodeFuncCode: e.target.value, selectedTemplateId: null }))}
                    placeholder={"def encode_func(data, req):\n    ...\n    return req"}
                    className="font-mono text-[11px] bg-white border border-gray-200 rounded px-2 py-1.5 resize-y focus:outline-none focus:border-blue-400 placeholder-gray-300" />
                </div>
              )}
              {showDecode && (
                <div className="flex flex-col gap-1">
                  <span className="text-gray-500">decode_func</span>
                  <textarea value={form.decodeFuncCode} rows={5} spellCheck={false}
                    onChange={e => setForm(f => ({ ...f, decodeFuncCode: e.target.value, selectedTemplateId: null }))}
                    placeholder={"def decode_func(msg):\n    return {'isdone': True}"}
                    className="font-mono text-[11px] bg-white border border-gray-200 rounded px-2 py-1.5 resize-y focus:outline-none focus:border-blue-400 placeholder-gray-300" />
                </div>
              )}
              {form.type === 'ros_action' && (
                <div className="flex flex-col gap-1">
                  <span className="text-gray-500">cancel_func <span className="text-gray-400">(optional)</span></span>
                  <textarea value={form.cancelFuncCode} rows={5} spellCheck={false}
                    onChange={e => setForm(f => ({ ...f, cancelFuncCode: e.target.value, selectedTemplateId: null }))}
                    placeholder={"def cancel_func(node, agent):\n    return agent.cancel_all_goals()"}
                    className="font-mono text-[11px] bg-white border border-gray-200 rounded px-2 py-1.5 resize-y focus:outline-none focus:border-blue-400 placeholder-gray-300" />
                  <span className="text-[10px] text-gray-400">
                    Leave empty for the default stop. Define it only when this action needs
                    something else (a stop service, a zero-velocity publish).
                  </span>
                </div>
              )}
            </>)
          })()}

          {/* WebRTC fields */}
          {form.type === 'webrtc' && (<>
            <input placeholder="agent_name" value={form.agentName}
              onChange={e => setForm(f => ({ ...f, agentName: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="host  e.g. 192.168.1.10" value={form.host}
              onChange={e => setForm(f => ({ ...f, host: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="port  (default 8443)" value={form.port}
              onChange={e => setForm(f => ({ ...f, port: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={form.isCamera} className="accent-blue-600"
                onChange={e => setForm(f => ({ ...f, isCamera: e.target.checked }))} />
              <span className="text-gray-600">is_camera</span>
            </label>
          </>)}

          {/* TCP fields */}
          {form.type === 'tcp' && (<>
            <input placeholder="agent_name" value={form.agentName}
              onChange={e => setForm(f => ({ ...f, agentName: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="host  e.g. localhost" value={form.host}
              onChange={e => setForm(f => ({ ...f, host: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="port  (default 8888)" value={form.port}
              onChange={e => setForm(f => ({ ...f, port: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={form.isClient} className="accent-blue-600"
                onChange={e => setForm(f => ({ ...f, isClient: e.target.checked }))} />
              <span className="text-gray-600">is_client <span className="text-gray-400">(uncheck → server)</span></span>
            </label>
            {!form.isClient && (
              <div className="flex flex-col gap-1">
                <span className="text-gray-500">run_func</span>
                <textarea value={form.runFuncCode} rows={6} spellCheck={false}
                  onChange={e => setForm(f => ({ ...f, runFuncCode: e.target.value }))}
                  placeholder={"def run_func(**kwargs):\n    # process incoming dict\n    return {'ok': True}"}
                  className="font-mono text-[11px] bg-white border border-gray-200 rounded px-2 py-1.5 resize-y focus:outline-none focus:border-blue-400 placeholder-gray-300" />
              </div>
            )}
          </>)}

          {/* ZeroMQ fields (REQ client / REP server) */}
          {form.type === 'zmq' && (<>
            <input placeholder="agent_name" value={form.agentName}
              onChange={e => setForm(f => ({ ...f, agentName: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="host  e.g. localhost" value={form.host}
              onChange={e => setForm(f => ({ ...f, host: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="port  (default 8888)" value={form.port}
              onChange={e => setForm(f => ({ ...f, port: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={form.isClient} className="accent-blue-600"
                onChange={e => setForm(f => ({ ...f, isClient: e.target.checked }))} />
              <span className="text-gray-600">is_client <span className="text-gray-400">(uncheck → server)</span></span>
            </label>
            {form.isClient && (
              <input placeholder="timeout ms  (default 10000)" value={form.timeout}
                onChange={e => setForm(f => ({ ...f, timeout: e.target.value }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            )}
            {!form.isClient && (
              <div className="flex flex-col gap-1">
                <span className="text-gray-500">run_func</span>
                <textarea value={form.runFuncCode} rows={6} spellCheck={false}
                  onChange={e => setForm(f => ({ ...f, runFuncCode: e.target.value }))}
                  placeholder={"def run_func(**kwargs):\n    # process incoming dict\n    return {'ok': True}"}
                  className="font-mono text-[11px] bg-white border border-gray-200 rounded px-2 py-1.5 resize-y focus:outline-none focus:border-blue-400 placeholder-gray-300" />
              </div>
            )}
          </>)}

          {/* WebSocket fields */}
          {form.type === 'websocket' && (<>
            <input placeholder="agent_name" value={form.agentName}
              onChange={e => setForm(f => ({ ...f, agentName: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="host  e.g. localhost" value={form.host}
              onChange={e => setForm(f => ({ ...f, host: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="port  (default 8888)" value={form.port}
              onChange={e => setForm(f => ({ ...f, port: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="path  (default /)" value={form.path}
              onChange={e => setForm(f => ({ ...f, path: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={form.isClient} className="accent-blue-600"
                onChange={e => setForm(f => ({ ...f, isClient: e.target.checked }))} />
              <span className="text-gray-600">is_client <span className="text-gray-400">(uncheck → server)</span></span>
            </label>
            {form.isClient && (<>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={form.secure} className="accent-blue-600"
                  onChange={e => setForm(f => ({ ...f, secure: e.target.checked }))} />
                <span className="text-gray-600">secure <span className="text-gray-400">(wss://)</span></span>
              </label>
              <input placeholder="timeout s  (default 10)" value={form.timeout}
                onChange={e => setForm(f => ({ ...f, timeout: e.target.value }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            </>)}
            {!form.isClient && (
              <div className="flex flex-col gap-1">
                <span className="text-gray-500">run_func</span>
                <textarea value={form.runFuncCode} rows={6} spellCheck={false}
                  onChange={e => setForm(f => ({ ...f, runFuncCode: e.target.value }))}
                  placeholder={"def run_func(**kwargs):\n    # process incoming dict\n    return {'ok': True}"}
                  className="font-mono text-[11px] bg-white border border-gray-200 rounded px-2 py-1.5 resize-y focus:outline-none focus:border-blue-400 placeholder-gray-300" />
              </div>
            )}
          </>)}

          {/* HTTP / REST fields */}
          {form.type === 'http' && (<>
            <input placeholder="agent_name" value={form.agentName}
              onChange={e => setForm(f => ({ ...f, agentName: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={form.isClient} className="accent-blue-600"
                onChange={e => setForm(f => ({ ...f, isClient: e.target.checked }))} />
              <span className="text-gray-600">is_client <span className="text-gray-400">(uncheck → server)</span></span>
            </label>
            {form.isClient && (<>
              <input placeholder="url  e.g. https://host/api/.../infer_array" value={form.url}
                onChange={e => setForm(f => ({ ...f, url: e.target.value }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
              <input placeholder="method  (default POST)" value={form.method}
                onChange={e => setForm(f => ({ ...f, method: e.target.value }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
              <input placeholder="bearer token  (optional)" value={form.token}
                onChange={e => setForm(f => ({ ...f, token: e.target.value }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
              <input placeholder="timeout s  (default 30)" value={form.timeout}
                onChange={e => setForm(f => ({ ...f, timeout: e.target.value }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            </>)}
            {!form.isClient && (<>
              <input placeholder="host  (default 0.0.0.0)" value={form.host}
                onChange={e => setForm(f => ({ ...f, host: e.target.value }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
              <input placeholder="port  (default 8888)" value={form.port}
                onChange={e => setForm(f => ({ ...f, port: e.target.value }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
              <input placeholder="path  (default /run)" value={form.path}
                onChange={e => setForm(f => ({ ...f, path: e.target.value }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
              <div className="flex flex-col gap-1">
                <span className="text-gray-500">run_func</span>
                <textarea value={form.runFuncCode} rows={6} spellCheck={false}
                  onChange={e => setForm(f => ({ ...f, runFuncCode: e.target.value }))}
                  placeholder={"def run_func(**kwargs):\n    # process posted JSON body\n    return {'ok': True}"}
                  className="font-mono text-[11px] bg-white border border-gray-200 rounded px-2 py-1.5 resize-y focus:outline-none focus:border-blue-400 placeholder-gray-300" />
              </div>
            </>)}
          </>)}

          {/* AI-server connection: servers in fallback order */}
          {isPool(form.type) && (() => {
            const kind = form.type as PoolKind
            const status = clients.find(c => c.id === editId)?.servers?.servers
            return (<>
              <input placeholder={`connection name  (default: ${KIND_DEFAULT_NAME[kind]})`} value={form.agentName}
                onChange={e => setForm(f => ({ ...f, agentName: e.target.value }))}
                title={kind === 'vlms' ? 'vlm: the qa skill and find verify · the active one also plans'
                  : kind === 'visions' ? 'visionserve: find / find_grasp / products' : 'whisper: reply / ask / qa'}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
              <ServerListEditor kind={kind} rows={form.servers} keysSaved={apiKeysSaved}
                status={editId ? status : undefined}
                onChange={servers => setForm(f => ({ ...f, servers }))} />
              <input placeholder="skip a failed / slow server for … s  (default 60)" value={form.cooldown}
                onChange={e => setForm(f => ({ ...f, cooldown: e.target.value.replace(/[^0-9.]/g, '') }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            </>)
          })()}

          {/* VisionServe fields */}
          {form.type === 'visionserve' && (<>
            <input placeholder="agent_name" value={form.agentName}
              onChange={e => setForm(f => ({ ...f, agentName: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="url  e.g. http://localhost:11435" value={form.url}
              onChange={e => setForm(f => ({ ...f, url: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="model  e.g. rf-detr" value={form.model}
              onChange={e => setForm(f => ({ ...f, model: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="timeout s  (default 30)" value={form.timeout}
              onChange={e => setForm(f => ({ ...f, timeout: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
          </>)}

          {/* Speech-to-text fields */}
          {form.type === 'stt' && (<>
            <input placeholder="agent_name  (default: whisper)" value={form.agentName}
              onChange={e => setForm(f => ({ ...f, agentName: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="url  e.g. http://192.168.0.6:8000" value={form.url}
              onChange={e => setForm(f => ({ ...f, url: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="model  e.g. deepdml/faster-whisper-large-v3-turbo-ct2" value={form.model}
              onChange={e => setForm(f => ({ ...f, model: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder="timeout s  (default 30)" value={form.timeout}
              onChange={e => setForm(f => ({ ...f, timeout: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <p className="text-[10px] text-gray-500">
              Used by reply / ask / qa. Mic and engine: Global Configs → HRI_CONFIGS
              (source: dashboard | robot · dashboard_stt: whisper | browser).
            </p>
          </>)}

          {/* SwitchBot fields */}
          {form.type === 'switchbot' && (<>
            <input placeholder="loc  e.g. laundry room  (turn_light::loc='laundry room')" value={form.loc}
              onChange={e => setForm(f => ({ ...f, loc: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 placeholder-gray-400" />
            <input placeholder="aliases  e.g. 세탁실, 빨래방  (comma-separated)" value={form.locAliases}
              onChange={e => setForm(f => ({ ...f, locAliases: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 placeholder-gray-400" />
            <input placeholder="mac  e.g. EB:6B:01:06:62:34" value={form.mac}
              onChange={e => setForm(f => ({ ...f, mac: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <input placeholder={`agent_name  (default: ${switchbotId(form.loc)})`} value={form.agentName}
              onChange={e => setForm(f => ({ ...f, agentName: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            <label className="flex items-center gap-1.5 text-gray-600">
              <input type="checkbox" checked={form.isDefault}
                onChange={e => setForm(f => ({ ...f, isDefault: e.target.checked }))} />
              default light (turn_light without loc)
            </label>
          </>)}

          {/* LLM fields */}
          {form.type === 'llm' && (<>
            <select value={form.provider} onChange={e => setForm(f => ({ ...f, provider: e.target.value as LLMProvider }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5">
              <option value="llama">Ollama (local)</option>
              <option value="chatgpt">ChatGPT</option>
              <option value="gemini">Gemini</option>
            </select>
            <input placeholder={`connection name  e.g. task_planner, vlm  (default: ${PROVIDER_AGENT_NAME[form.provider]})`}
              value={form.agentName}
              onChange={e => setForm(f => ({ ...f, agentName: e.target.value }))}
              title="task_planner: the active LLM plans · vlm: the qa skill's vision model"
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            {form.provider === 'llama' && (
              <input placeholder="url  e.g. http://localhost:11434" value={form.url}
                onChange={e => setForm(f => ({ ...f, url: e.target.value }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            )}
            <input placeholder="model  (optional)" value={form.model}
              onChange={e => setForm(f => ({ ...f, model: e.target.value }))}
              className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            {form.provider === 'llama' && (
              <input placeholder="num_ctx  e.g. 8192  (Ollama context; blank = server default)" value={form.numCtx}
                onChange={e => setForm(f => ({ ...f, numCtx: e.target.value.replace(/[^0-9]/g, '') }))}
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
            )}
            {(form.provider === 'chatgpt' || form.provider === 'gemini') && (
              <div className="flex flex-col gap-1">
                <input
                  type="password"
                  placeholder={apiKeysSaved[form.provider] ? '••••••  (saved — leave blank to keep)' : 'API key'}
                  value={form.apiKey}
                  onChange={e => setForm(f => ({ ...f, apiKey: e.target.value }))}
                  className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1.5 font-mono placeholder-gray-400" />
                {apiKeysSaved[form.provider] && (
                  <span className="text-[10px] text-green-600">✓ Key saved</span>
                )}
              </div>
            )}
          </>)}

          {formError && (
            <div className="bg-red-50 border border-red-200 text-red-700 rounded px-2 py-1.5 text-[11px] break-words">
              {formError}
            </div>
          )}
          <div className="flex gap-2">
            <button onClick={submitForm}
              className="px-3 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded">
              {editId ? 'Update' : 'Add'}
            </button>
            <button onClick={cancelForm}
              className="px-3 py-1 bg-gray-200 hover:bg-gray-300 text-gray-700 rounded">Cancel</button>
          </div>
        </div>
      )}

      {saveWarning && (
        <div data-testid="save-warning" className="bg-amber-50 border border-amber-200 text-amber-800 rounded px-2 py-1.5 text-[11px] break-words flex gap-2">
          <span className="flex-1">{saveWarning}</span>
          <button onClick={() => setSaveWarning(null)} title="Dismiss" className="text-amber-600 hover:text-amber-800">×</button>
        </div>
      )}

      {/* Client list */}
      <div className="flex flex-col gap-1">
        {(() => {
          const filtered = clients.filter(c =>
            !connSearch || (c.name || c.id).toLowerCase().includes(connSearch.toLowerCase())
          )
          const groupMap = new Map<string, ClientEntry[]>()
          for (const c of filtered) {
            const kind = KIND_OF[c.type]
            const head = kind ? KIND_HEAD[kind] : getHead(c.name || c.id)
            if (!groupMap.has(head)) groupMap.set(head, [])
            groupMap.get(head)!.push(c)
          }
          // VLMs / Visions / Voices first, then the rest in their usual order
          const groups = Array.from(groupMap.entries()).map(([head, entries]) => ({ head, entries }))
            .sort((a, b) => {
              const r = (h: string) => { const i = Object.values(KIND_HEAD).indexOf(h); return i < 0 ? 9 : i }
              return r(a.head) - r(b.head)
            })
          const searchOpen = connSearch.length > 0

          const renderRow = (c: ClientEntry) => (
            <div key={c.id} className="flex flex-col">
              <div className="flex items-center gap-2 px-2 py-1.5 bg-gray-50 hover:bg-gray-100 rounded border border-gray-200 group">
                {c.servers ? (
                  <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${LEVEL_DOT[c.servers.level]}`}
                    title={LEVEL_TITLE[c.servers.level]} />
                ) : (
                <span
                  className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${c.connected ? 'bg-green-500' : 'bg-red-400'}`}
                  title={c.connected ? 'Connected' : (c.error || 'Not connected')}
                />
                )}
                {c.type === 'switchbot' && (
                  <input
                    type="radio"
                    name="switchbot-default"
                    checked={c.config?.default === true}
                    onChange={() => setSwitchbotDefault(c)}
                    className="accent-amber-500 flex-shrink-0 cursor-pointer"
                    title={c.config?.default === true ? 'Default light (turn_light without loc)' : 'Make this the default light'}
                  />
                )}
                {(c.type === 'llm' || c.type === 'vlms') && (
                  <input
                    type="radio"
                    name="llm-active"
                    checked={c.is_active}
                    onChange={() => setActive(c.id)}
                    className="accent-blue-600 flex-shrink-0 cursor-pointer"
                    title={c.is_active ? 'Active LLM (resolves dm.get_client("llm"))' : 'Set as active LLM'}
                  />
                )}
                <span className="text-xs text-gray-800 font-mono flex-1 truncate">
                  {c.name || c.id}
                  {c.type === 'switchbot' && c.config?.loc != null && (
                    <span className="text-gray-400 font-sans"> · {String(c.config.loc)}</span>
                  )}
                </span>
                <span className="text-[10px] text-gray-400 flex-shrink-0">{TYPE_LABELS[c.type]}</span>
                <button onClick={() => startEdit(c)}
                  className="text-gray-400 hover:text-blue-500 opacity-0 group-hover:opacity-100 text-xs">edit</button>
                <button onClick={() => remove(c.id)}
                  className="text-gray-400 hover:text-red-500 opacity-0 group-hover:opacity-100 text-base leading-none">×</button>
              </div>
              {c.error && !c.connected && (
                <p className="text-[10px] text-red-500 px-2 pb-1 truncate" title={c.error}>{c.error}</p>
              )}
              {isPool(c.type) && c.servers && (
                <div className="flex flex-col pl-5 pr-2 py-0.5 gap-0.5">
                  {c.servers.servers.map(sv => (
                    <div key={sv.idx} className={`flex items-center gap-1.5 text-[10px] ${sv.enabled ? 'text-gray-600' : 'text-gray-400 line-through'}`}
                      title={sv.error || sv.status}>
                      <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${STATUS_DOT[sv.status] ?? 'bg-gray-300'}`} />
                      <span className="font-mono truncate">#{sv.idx + 1} {sv.label}</span>
                      {c.servers?.using === sv.idx && <span className="text-blue-600 flex-shrink-0">← in use</span>}
                      {sv.status === 'slow' && <span className="text-amber-600 flex-shrink-0">slow / CPU</span>}
                      {sv.cooldown > 0 && <span className="text-gray-400 flex-shrink-0">skip {sv.cooldown}s</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )

          return groups.map(({ head, entries }) => {
            const key = `conn:${head}`
            const userOpen = expandedGroups.has(key)
            const open = userOpen || searchOpen
            const connected = entries.filter(e => e.connected).length
            const toggle = () => setExpandedGroups(prev => {
              const next = new Set(prev)
              userOpen ? next.delete(key) : next.add(key)
              return next
            })
            return (
              <div key={head} className="flex flex-col">
                <button
                  onClick={toggle}
                  className="flex items-center gap-2 px-2 py-1 hover:bg-gray-50 rounded text-left"
                >
                  <span className="text-[10px] text-gray-500">{open ? '▾' : '▸'}</span>
                  <span className="text-xs font-mono font-medium text-gray-700">{head}</span>
                  <span className="text-[10px] text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded border border-gray-200">
                    {connected}/{entries.length}
                  </span>
                </button>
                {open && (
                  <div className="flex flex-col gap-1 mt-0.5 pl-3">
                    {entries.map(renderRow)}
                  </div>
                )}
              </div>
            )
          })
        })()}
        {clients.length === 0 && (
          <p className="text-xs text-gray-400 text-center py-3">No connections yet</p>
        )}
      </div>

      </div>)} {/* end connOpen */}
      </div> {/* end connections border panel */}

      {/* Quick-connect popup */}
      {quickPending && (() => {
        const recs = recommendTemplates(quickPending.iface, quickPending.type)
        const isBuiltin = recs[0]?.builtin && recs[0].interfaces.includes(quickPending.iface)
        const showEncode = !isBuiltin && (quickPending.type !== 'ros_topic' || !quickPending.isClient)
        const showDecode = !isBuiltin && (quickPending.type !== 'ros_topic' || quickPending.isClient)
        const applyTemplate = (t: RosTemplate) => {
          setQuickPending(p => p && ({
            ...p,
            selectedTemplateId: t.id,
            encodeFuncCode: t.encode_func ?? '',
            decodeFuncCode: t.decode_func ?? '',
            // A template without a cancel sample says nothing about cancelling —
            // keep the one already in the box instead of clearing it.
            cancelFuncCode: t.cancel_func ?? p.cancelFuncCode,
          }))
        }
        return (
          <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50">
            <div className="bg-white rounded-lg shadow-lg p-4 w-[500px] max-h-[90vh] overflow-y-auto flex flex-col gap-3 text-xs">
              <p className="text-sm font-semibold text-gray-800">Add ROS Connection</p>

              {/* Interface badge */}
              <div className="flex flex-col gap-1">
                <span className="text-gray-500 text-[10px] uppercase tracking-wide">data_interface</span>
                <span className="font-mono text-[11px] text-blue-700 bg-blue-50 border border-blue-200 rounded px-2 py-1 break-all">
                  {quickPending.iface}
                </span>
              </div>

              {/* conn_name */}
              <div className="flex flex-col gap-1">
                <span className="text-gray-500">conn_name</span>
                <span className="font-mono text-gray-800 bg-gray-50 border border-gray-200 rounded px-2 py-1">{quickPending.connName}</span>
              </div>

              {/* agent_name */}
              <div className="flex flex-col gap-1">
                <label className="text-gray-500">agent_name <span className="text-gray-400">(empty = conn_name)</span></label>
                <input
                  autoFocus
                  value={quickPending.agentName}
                  onChange={e => setQuickPending(p => p && ({ ...p, agentName: e.target.value }))}
                  onKeyDown={e => { if (e.key === 'Escape') setQuickPending(null) }}
                  placeholder={quickPending.connName}
                  className="bg-white border border-gray-300 rounded px-2 py-1.5 font-mono placeholder-gray-300 focus:outline-none focus:border-blue-500"
                />
              </div>

              {/* Checkboxes */}
              <div className="flex gap-4">
                <label className="flex items-center gap-1.5 cursor-pointer select-none">
                  <input type="checkbox" checked={quickPending.isCamera} className="accent-blue-600"
                    onChange={e => setQuickPending(p => p && ({ ...p, isCamera: e.target.checked }))} />
                  <span className="text-gray-600">is_camera</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer select-none">
                  <input type="checkbox" checked={quickPending.isClient} className="accent-blue-600"
                    onChange={e => setQuickPending(p => p && ({ ...p, isClient: e.target.checked }))} />
                  <span className="text-gray-600">is_client</span>
                </label>
              </div>

              {/* Built-in badge */}
              {isBuiltin ? (
                <div className="flex items-center gap-2 bg-green-50 border border-green-200 rounded px-3 py-2">
                  <span className="text-green-600 text-base">✓</span>
                  <span className="text-green-700 font-medium">Built-in — no custom functions needed</span>
                </div>
              ) : (
                <>
                  {/* Template recommendations */}
                  <div className="flex flex-col gap-1.5">
                    <span className="text-gray-500 text-[10px] uppercase tracking-wide">Templates</span>
                    <div className="flex flex-wrap gap-1.5">
                      {recs.map(t => (
                        <button
                          key={t.id}
                          title={t.description}
                          onClick={() => applyTemplate(t)}
                          className={`px-2 py-1 rounded border text-[11px] transition-colors ${
                            quickPending.selectedTemplateId === t.id
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-gray-50 text-gray-700 border-gray-300 hover:bg-gray-100'
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* encode_func */}
                  {showEncode && (
                    <div className="flex flex-col gap-1">
                      <span className="text-gray-500">encode_func</span>
                      <textarea
                        value={quickPending.encodeFuncCode}
                        onChange={e => setQuickPending(p => p && ({ ...p, encodeFuncCode: e.target.value, selectedTemplateId: null }))}
                        rows={5}
                        spellCheck={false}
                        placeholder={"def encode_func(data, req):\n    ...\n    return req"}
                        className="font-mono text-[11px] bg-gray-50 border border-gray-200 rounded px-2 py-1.5 resize-y focus:outline-none focus:border-blue-400 placeholder-gray-300"
                      />
                    </div>
                  )}

                  {/* decode_func */}
                  {showDecode && (
                    <div className="flex flex-col gap-1">
                      <span className="text-gray-500">decode_func</span>
                      <textarea
                        value={quickPending.decodeFuncCode}
                        onChange={e => setQuickPending(p => p && ({ ...p, decodeFuncCode: e.target.value, selectedTemplateId: null }))}
                        rows={5}
                        spellCheck={false}
                        placeholder={"def decode_func(msg):\n    return {'isdone': True}"}
                        className="font-mono text-[11px] bg-gray-50 border border-gray-200 rounded px-2 py-1.5 resize-y focus:outline-none focus:border-blue-400 placeholder-gray-300"
                      />
                    </div>
                  )}
                </>
              )}

              {/* cancel_func — actions only, prefilled with the default stop */}
              {quickPending.type === 'ros_action' && (
                <div className="flex flex-col gap-1">
                  <span className="text-gray-500">cancel_func</span>
                  <textarea
                    value={quickPending.cancelFuncCode}
                    onChange={e => setQuickPending(p => p && ({ ...p, cancelFuncCode: e.target.value, selectedTemplateId: null }))}
                    rows={5}
                    spellCheck={false}
                    placeholder={"def cancel_func(node, agent):\n    return agent.cancel_all_goals()"}
                    className="font-mono text-[11px] bg-gray-50 border border-gray-200 rounded px-2 py-1.5 resize-y focus:outline-none focus:border-blue-400 placeholder-gray-300"
                  />
                </div>
              )}

              <div className="flex gap-2 justify-end pt-1">
                <button onClick={() => setQuickPending(null)}
                  className="px-3 py-1 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded">Cancel</button>
                <button onClick={confirmQuickConnect}
                  className="px-3 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded">Add</button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ROS scan results */}
      {rosData && (
        <div className="border border-gray-200 rounded text-xs">
          {/* Collapsible header */}
          <button
            onClick={() => setRosOpen(o => !o)}
            className="w-full flex items-center gap-2 px-3 py-2 bg-gray-50 hover:bg-gray-100 rounded text-left"
          >
            <span className="text-[10px]">{rosOpen ? '▾' : '▸'}</span>
            <span className="font-medium text-gray-700">Scan Results</span>
            <div className="flex gap-1.5 ml-1">
              {(['service', 'topic', 'action'] as const).map(kind => {
                const count = (rosData[kind] ?? []).length
                if (count === 0) return null
                return (
                  <span key={kind} className="text-[10px] px-1.5 py-0.5 bg-gray-200 text-gray-600 rounded">
                    {kind}s {count}
                  </span>
                )
              })}
            </div>
            <button
              onClick={e => { e.stopPropagation(); setRosData(null); setRosOpen(false) }}
              className="ml-auto text-gray-400 hover:text-gray-600 text-base leading-none"
              title="Close"
            >×</button>
          </button>

          {/* Content */}
          {rosOpen && (
            <div className="flex flex-col gap-2 p-2">
              <input
                value={rosSearch}
                onChange={e => setRosSearch(e.target.value)}
                placeholder="Search…"
                className="bg-white border border-gray-200 text-gray-800 rounded px-2 py-1 placeholder-gray-400"
              />
              {(['service', 'topic', 'action'] as const).map(kind => {
                const allItems = rosData[kind] ?? []
                const items = rosSearch
                  ? allItems.filter(([name]: [string, string]) =>
                      name.toLowerCase().includes(rosSearch.toLowerCase()))
                  : allItems
                if (items.length === 0) return null
                const groups = groupItems(items)
                const rosType = `ros_${kind}` as 'ros_service' | 'ros_topic' | 'ros_action'

                const renderRow = ([name, iface]: [string, string], indent = false) => (
                  <div key={name} className={`flex items-center gap-1 group ${indent ? 'pl-3' : ''}`}>
                    <span className="font-mono text-gray-700 truncate">{name}</span>
                    <span className="text-[10px] text-gray-400 truncate flex-1">{iface}</span>
                    <button
                      onClick={() => quickConnect(name, rosType, iface)}
                      className="text-blue-500 hover:text-blue-400 opacity-0 group-hover:opacity-100 text-[10px] flex-shrink-0"
                    >+ add</button>
                  </div>
                )

                return (
                  <div key={kind}>
                    <p className="text-gray-500 uppercase text-[10px] mb-1">{kind}s</p>
                    <div className="max-h-40 overflow-y-auto flex flex-col gap-0.5">
                      {groups.map(({ head, entries }) => {
                        if (entries.length === 1) return renderRow(entries[0])
                        const key = `${kind}:${head}`
                        const open = expandedGroups.has(key)
                        const toggle = () => setExpandedGroups(prev => {
                          const next = new Set(prev)
                          open ? next.delete(key) : next.add(key)
                          return next
                        })
                        return (
                          <div key={head}>
                            <button
                              onClick={toggle}
                              className="flex items-center gap-1 w-full text-left text-gray-600 hover:text-gray-900 py-0.5"
                            >
                              <span className="text-[10px]">{open ? '▾' : '▸'}</span>
                              <span className="font-mono font-medium">{head}</span>
                              <span className="text-gray-400 text-[10px]">({entries.length})</span>
                            </button>
                            {open && (
                              <div className="flex flex-col gap-0.5">
                                {entries.map(e => renderRow(e, true))}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
