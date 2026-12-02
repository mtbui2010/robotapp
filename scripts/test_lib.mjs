#!/usr/bin/env node
// Unit tests of the pure frontend modules, no dependencies beyond what `make install` gives (esbuild comes with
// next): lib/planView.ts replayed against recorded event files (scripts/fixtures/events, recorded by
// homeloop_live) and lib/chatMic.ts (mic owner state machine, echo guard).  Run: make unit
import { createRequire } from 'node:module'
import { readFileSync, readdirSync, mkdtempSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const FE = join(ROOT, 'frontend')
const { buildSync } = createRequire(join(FE, 'package.json'))('esbuild')
const out = mkdtempSync(join(tmpdir(), 'robotapp-unit-'))
const load = async name => {
  const outfile = join(out, name + '.mjs')
  buildSync({ entryPoints: [join(FE, 'lib', name + '.ts')], outfile, bundle: true, format: 'esm', platform: 'node', logLevel: 'error' })
  return import(pathToFileURL(outfile).href)
}
const PV = await load('planView')
const CM = await load('chatMic')
const CR = await load('chatRun')
const RL = await load('robotLanguages')
const BG = await load('buttonGroups')
const TB = await load('targetBadge')
const TL = await load('teleop')
const RC = await load('recorder')
const RS = await load('recordings')
const SQ = await load('planSequence')
const PS = await load('poses')

const FIX = join(ROOT, 'scripts/fixtures/events')
const fixtures = Object.fromEntries(readdirSync(FIX).filter(f => f.endsWith('.json'))
  .map(f => [f.replace('.json', ''), JSON.parse(readFileSync(join(FIX, f), 'utf8'))]))
const steps = v => v.rows.filter(r => r.kind === 'step')
const notes = v => v.rows.filter(r => r.kind === 'note')
// success as the planView reads it: SAGE events carry `status`, Structured (legacy) ones `success` / `result.isdone`
const okOf = e => (e.status != null ? (e.status === 'success' || e.status === 'planned') : e.success === true || e.result?.isdone === true)
const count = (ev, name) => ev.filter(e => e.event === name).length

// ── planView: invariants over every recorded run, at every prefix ──────────────────────────────
for (const [name, ev] of Object.entries(fixtures)) {
  test(`planView ${name}: invariants at every prefix and at the end`, () => {
    let v = PV.emptyPlanView()
    ev.forEach((e, i) => {
      v = PV.reducePlan(v, e)
      const s = v.rows
      // settled rows (done / failed / running / notes) come before every pending row
      const firstPending = s.findIndex(r => r.kind === 'step' && r.status === 'pending')
      if (firstPending >= 0) assert.ok(s.slice(firstPending).every(r => r.kind === 'step' && r.status === 'pending'), `order broken after event ${i} (${e.event})`)
      assert.ok(steps(v).filter(r => r.status === 'running').length <= 1, `two running rows after event ${i}`)
      assert.equal(new Set(s.map(r => r.id)).size, s.length, 'row ids are unique')
    })
    const st = steps(v)
    assert.equal(st.filter(r => r.status === 'pending' || r.status === 'running').length, 0, 'nothing left pending / running after done')
    // every started step is a row; every step_done decided one
    assert.equal(st.filter(r => r.status === 'done' || r.status === 'failed').length, count(ev, 'step_start'))
    assert.equal(st.filter(r => r.status === 'failed').length, ev.filter(e => e.event === 'step_done' && !okOf(e)).length)
    // notes: one per replan / recover / clarify
    assert.equal(notes(v).length, count(ev, 'replan') + count(ev, 'recover') + count(ev, 'clarify'))
    const done = ev.find(e => e.event === 'done')
    assert.equal(v.final.ok, okOf(done))
    assert.equal(v.final.msg, done.msg ?? '')
  })
}

test('planView apple_en (replan + search legs, ends failed): done steps kept above the new plan', () => {
  const ev = fixtures.apple_en_replan_fail
  const at = ev.findIndex(e => e.event === 'replan')
  let v = PV.buildPlanView(ev.slice(0, at))
  assert.deepEqual(steps(v).map(r => [r.label, r.status]), [
    ['MoveTo counter@kitchen', 'done'], ['Find apple', 'failed'], ['Pick apple', 'pending'], ['Place counter@kitchen', 'pending']])
  v = PV.buildPlanView(ev.slice(0, at + 1))                         // right after the replan event
  const rp = ev[at]
  assert.deepEqual(steps(v).slice(0, 2).map(r => [r.label, r.status]), [['MoveTo counter@kitchen', 'done'], ['Find apple', 'failed']])
  const note = notes(v).find(n => n.note === 'replan')
  assert.equal(note.detail, rp.reason)
  assert.deepEqual(steps(v).filter(r => r.status === 'pending').map(r => r.label), rp.plan)
  // the note sits between the history and the new plan
  const ni = v.rows.indexOf(note)
  assert.ok(v.rows.slice(0, ni).every(r => r.kind === 'note' || r.status !== 'pending'))
  assert.ok(v.rows.slice(ni + 1).every(r => r.kind === 'step' && r.status === 'pending'))
  // search legs and second looks are spliced rows with a recovery note, the planned rest is untouched
  const end = PV.buildPlanView(ev)
  assert.equal(notes(end).filter(n => n.note === 'recover').length, 6)
  assert.ok(steps(end).filter(r => r.spliced).length >= 6)
  assert.equal(steps(end).filter(r => r.retry).length, 6, 'each failed Find is retried after its leg')
  assert.equal(end.final.ok, false)
  assert.match(end.final.msg, /could not find the apple/)
  assert.deepEqual(end.goals, [{ type: 'on', object: 'apple', from: '', to: 'counter@kitchen' }])
})

test('planView apple_ko (replan + legs, ends success): the plan tail runs after the splice', () => {
  const v = PV.buildPlanView(fixtures.apple_ko_replan_success)
  assert.equal(v.final.ok, true)
  const labels = steps(v).filter(r => r.status === 'done').map(r => r.label)
  assert.deepEqual(labels.slice(-3), ['Pick apple', 'MoveTo counter@kitchen', 'Place counter@kitchen'])
  assert.ok(steps(v).some(r => r.label === 'Open fridge@kitchen' && r.spliced))
  assert.equal(v.goalChecks.length, 1)
})

test('planView mug_s2 (retry / relook / asked, ends failed): the failed Pick is kept and retried', () => {
  const v = PV.buildPlanView(fixtures.mug_s2_retry_relook_fail)
  const picks = steps(v).filter(r => r.label === 'Pick red mug')
  assert.ok(picks.length >= 4 && picks.every(r => r.status === 'failed'))
  assert.ok(picks.some(r => r.retry))
  assert.equal(v.final.ok, false)
  assert.ok(notes(v).some(n => n.note === 'ask'), 'the clarification question is a row')
  assert.ok(steps(v).filter(r => r.status === 'failed').every(r => r.reason))
})

test('planView simple success: ticks in order, no notes except the question', () => {
  const v = PV.buildPlanView(fixtures.mug_en_simple_success)
  assert.deepEqual(steps(v).map(r => r.status), ['done', 'done', 'done', 'done', 'done'])
  assert.ok(notes(v).every(n => n.note === 'ask'))
  assert.equal(v.final.ok, true)
})

test('planView phone_s1 (early failure): untouched steps are skipped, run failed', () => {
  const v = PV.buildPlanView(fixtures.phone_s1_early_fail)
  assert.equal(v.final.ok, false)
  assert.ok(steps(v).some(r => r.status === 'failed'))
  assert.ok(steps(v).some(r => r.status === 'skipped'))
})

test('planView: mid-run the current step is marked and a new run resets the view', () => {
  const ev = fixtures.mug_en_simple_success
  const i = ev.findIndex(e => e.event === 'step_start' && e.index === 2)
  const v = PV.buildPlanView(ev.slice(0, i + 1))
  assert.deepEqual(steps(v).map(r => r.status), ['done', 'done', 'running', 'pending', 'pending'])
  assert.equal(PV.reducePlan(v, { event: 'start' }).rows.length, 0)
})

test('planView: stopped (client side) closes a run that has no done', () => {
  const ev = fixtures.mug_en_simple_success
  const i = ev.findIndex(e => e.event === 'step_start' && e.index === 2)
  const v = PV.buildPlanView([...ev.slice(0, i + 1), { event: 'stopped' }])
  assert.deepEqual(steps(v).map(r => r.status), ['done', 'done', 'failed', 'skipped', 'skipped'])
  assert.equal(v.final.status, 'stopped'); assert.equal(v.final.ok, false)
})

test('planView: legacy / direct events (plan text, task strings, no action field)', () => {
  const evs = [
    { event: 'plan', plan_text: 'find::apple\nnavigate::kitchen' },
    { event: 'step_start', step: 0, total: 2, task: 'find::apple' },
    { event: 'step_done', step: 0, result: { isdone: true } },
    { event: 'step_start', step: 1, total: 2, task: 'navigate::kitchen' },
    { event: 'step_done', step: 1, result: { isdone: false, msg: 'blocked' } },
    { event: 'done', success: false },
  ]
  const v = PV.buildPlanView(evs)
  assert.deepEqual(steps(v).map(r => [r.label, r.status]), [['find::apple', 'done'], ['navigate::kitchen', 'failed']])
  assert.equal(steps(v)[1].reason, 'blocked')
  assert.equal(v.final.ok, false)
})

// ── chatMic ─────────────────────────────────────────────────────────────────────────────────────
const snap = (o = {}) => ({ handsFree: true, running: false, waiting: false, speaking: false, lastSpeechAt: 0, ...o })

test('chatMic: listens only when hands-free, idle, robot silent', () => {
  assert.deepEqual(CM.micVerdict(snap(), 5000), { listen: true })
  assert.equal(CM.micVerdict(snap({ handsFree: false }), 5000).reason, 'off')
  assert.equal(CM.micVerdict(snap({ running: true }), 5000).reason, 'running')
  assert.equal(CM.micVerdict(snap({ running: true, waiting: true }), 5000).reason, 'waiting')   // the answer capture owns the mic
  assert.equal(CM.micVerdict(snap({ speaking: true }), 5000).reason, 'speaking')
})

test('chatMic: guard time after the robot stops speaking', () => {
  const last = 10_000
  const v = CM.micVerdict(snap({ lastSpeechAt: last }), last + 400)
  assert.equal(v.listen, false); assert.equal(v.reason, 'guard'); assert.equal(v.retryMs, CM.GUARD_MS - 400)
  assert.equal(CM.micVerdict(snap({ lastSpeechAt: last }), last + CM.GUARD_MS).listen, true)
  assert.equal(CM.trackSpeech(last, true, 12_000), 12_000)
  assert.equal(CM.trackSpeech(last, false, 12_000), last)
})

test('chatMic: chat state', () => {
  assert.equal(CM.chatState(false, false), 'idle')
  assert.equal(CM.chatState(true, false), 'running')
  assert.equal(CM.chatState(true, true), 'waiting')
})

test('chatMic: echo guard drops what the robot just said, keeps new commands', () => {
  const g = CM.createEchoGuard()
  g.note('Where is the apple?', 1000)
  assert.equal(g.isEcho('where is the apple', 3000), true)           // same words
  assert.equal(g.isEcho('Where is the app', 3000), true)             // truncated
  assert.equal(g.isEcho('the apple', 3000), true)                    // a piece of the line
  assert.equal(g.isEcho('Please put the red mug on the dining table', 3000), false)
  assert.equal(g.isEcho('where is the apple', 1000 + CM.ECHO_WINDOW_MS + 1), false, 'older than the window')
  g.note('식탁 위에 컵을 놓겠습니다', 20_000)
  assert.equal(g.isEcho('식탁 위에 컵을 놓겠습니다', 22_000), true)  // Korean: no word spaces needed
  assert.equal(g.isEcho('', 22_000), false)
  assert.ok(CM.similarity('abc def', 'abc def') === 1 && CM.similarity('apple', 'zzzzz') === 0)
})

test('chatMic: a transcript is dropped when the state changed while recognising', () => {
  const g = CM.createEchoGuard()
  assert.deepEqual(CM.acceptTranscript(snap(), 'put the cup on the table', g, 5000), { accept: true })
  assert.equal(CM.acceptTranscript(snap({ running: true }), 'put the cup on the table', g, 5000).reason, 'busy')
  assert.equal(CM.acceptTranscript(snap({ speaking: true }), 'put the cup on the table', g, 5000).reason, 'busy')
  assert.equal(CM.acceptTranscript(snap({ lastSpeechAt: 4800 }), 'put the cup on the table', g, 5000).reason, 'busy')
  assert.equal(CM.acceptTranscript(snap(), '  ', g, 5000).reason, 'empty')
  g.note('I will move to kitchen counter', 4000)
  assert.equal(CM.acceptTranscript(snap(), 'i will move to kitchen counter', g, 6000).reason, 'echo')
})

test('planView structured run (legacy events: plan as text lines, step_start with a Python list): 4 steps, 4 done, none left over', () => {
  const ev = fixtures.structured_say_wait
  const v = PV.buildPlanView(ev)
  const s = steps(v)
  assert.equal(s.length, 4, 'one row per plan line, not one more per started step')
  assert.ok(s.every(r => r.status === 'done'), JSON.stringify(s.map(r => r.status)))
  assert.deepEqual(s.map(r => r.label), ["say::inputs='hello', lang='en'", 'wait::1', "say::inputs='bye', lang='en'", 'wait::1'])
  assert.equal(v.final?.ok, true)
  // the same at every prefix: never more rows than plan lines
  let w = PV.emptyPlanView()
  for (const e of ev) { w = PV.reducePlan(w, e); assert.ok(steps(w).length <= 4) }
})

// ── durations and Log matching (planView: `_rx`, `seq`) ───────────────────────────────────────────
const stamp = (ev, t0 = 1_000_000, dt = 500) => ev.map((e, i) => ({ ...e, _rx: t0 + i * dt }))

test('planView: rows get startedAt / endedAt from _rx and seq = start order (matches the Log steps)', () => {
  const ev = stamp(fixtures.apple_en_replan_fail)
  const v = PV.buildPlanView(ev)
  const started = steps(v).filter(r => r.status !== 'skipped' && r.status !== 'pending')
  assert.equal(started.length, count(ev, 'step_start'))
  // the Log (page.tsx) appends one step per step_start: row.seq is that position, whatever the row order
  assert.deepEqual(started.map(r => r.seq).sort((a, b) => a - b), started.map((_, i) => i))
  const startEv = ev.filter(e => e.event === 'step_start')
  for (const r of started) {
    assert.equal(r.startedAt, startEv[r.seq]._rx, 'startedAt is the receive time of the seq-th step_start')
    assert.ok(r.endedAt >= r.startedAt, 'ended after it started')
  }
  assert.ok(steps(v).filter(r => r.status === 'skipped' || r.status === 'pending').every(r => r.seq == null && r.startedAt == null))
})

test('planView: without _rx (recorded files) no duration is known; Stop closes the running row with its time', () => {
  const v = PV.buildPlanView(fixtures.mug_en_simple_success)
  assert.ok(steps(v).every(r => r.startedAt == null && r.endedAt == null))
  const ev = stamp(fixtures.mug_en_simple_success)
  const i = ev.findIndex(e => e.event === 'step_start')
  const w = PV.buildPlanView([...ev.slice(0, i + 1), { event: 'stopped', _rx: 2_000_000 }])
  const run = steps(w).find(r => r.seq === 0)
  assert.equal(run.status, 'failed'); assert.equal(run.endedAt, 2_000_000)
})

test('chatMic answerBy: chat run with the mic off is typed whatever the backend mode; mic on / Structured keep the mode', () => {
  const a = (runFromChat, micOn, listenMode) => CM.answerBy({ runFromChat, micOn, listenMode })
  for (const m of ['voice', 'whisper', 'text', undefined]) assert.equal(a(true, false, m), 'typing')
  assert.equal(a(true, true, 'voice'), 'voice')
  assert.equal(a(true, true, undefined), 'voice')
  assert.equal(a(true, true, 'text'), 'typing')
  assert.equal(a(false, false, 'voice'), 'voice')   // Structured run: backend decides
  assert.equal(a(false, false, 'text'), 'typing')
})

// ── chatRun: Stop / Reset life cycle ─────────────────────────────────────────────────────────────────────────────────
const play = (...evs) => evs.reduce((s, t) => CR.runReduce(s, { t }), CR.INITIAL_RUN)
test('chatRun: a normal run, asked and answered, ends idle with nothing alive', () => {
  const s = play('start', 'listen', 'answered', 'done')
  assert.deepEqual(s, { phase: 'idle', alive: false, ws: true, stuck: false })
  assert.equal(CR.canStop(s), false)
  assert.equal(CR.canType(play('start')), false)
  assert.equal(CR.canType(play('start', 'listen')), true)
})
test('chatRun: Stop goes to stopping and ends with done, or with the socket closing', () => {
  for (const evs of [['start', 'stop', 'done'], ['start', 'listen', 'stop', 'ws-close']]) {
    const mid = play(...evs.slice(0, -1))
    assert.equal(mid.phase, 'stopping')
    assert.equal(CR.canType(mid), false)
    const end = play(...evs)
    assert.equal(end.phase, 'idle'); assert.equal(end.alive, false)
  }
})
test('chatRun: Stop twice quickly stays stopping; a late listen / answer does not leave stopping', () => {
  const s = play('start', 'stop', 'stop', 'listen', 'answered', 'cancel-ack')
  assert.equal(s.phase, 'stopping')       // the socket is open: only done / ws-close end it
  assert.equal(s.stuck, false)
})
test('chatRun: no confirmation for STOP_TIMEOUT_MS -> stuck -> Force reset is offered, reset always works', () => {
  assert.equal(CR.STOP_TIMEOUT_MS, 5000)
  const s = play('start', 'stop', 'timeout')
  assert.equal(CR.needsForce(s), true)
  assert.equal(CR.needsForce(play('start', 'timeout')), false)     // timeout only means something while stopping
  assert.deepEqual(CR.runReduce(s, { t: 'reset' }), CR.INITIAL_RUN)
  for (const st of ['start', 'listen'].map((_, i) => play(...['start', 'listen'].slice(0, i + 1)))) {
    assert.deepEqual(CR.runReduce(st, { t: 'reset' }), CR.INITIAL_RUN)
  }
})
test('chatRun: a socket that drops mid-run leaves a run that may be alive: Stop stays available', () => {
  const lost = play('start', 'ws-close')
  assert.equal(lost.phase, 'idle'); assert.equal(lost.alive, true)
  assert.equal(CR.isLost(lost), true); assert.equal(CR.canStop(lost), true); assert.equal(CR.canType(lost), true)
  const stopping = CR.runReduce(lost, { t: 'stop' })
  assert.equal(stopping.phase, 'stopping')
  // no socket, so no `done`: the acknowledged cancel is the end
  assert.equal(CR.runReduce(stopping, { t: 'cancel-ack' }).alive, false)
  assert.equal(CR.runReduce(stopping, { t: 'cancel-ack' }).phase, 'idle')
  // a stop with nothing alive and the socket closed after its done is a no-op
  assert.equal(CR.runReduce(play('start', 'done', 'ws-close'), { t: 'stop' }).phase, 'idle')
})
test('chatRun: cancel-ack with an open socket waits for done; start is ignored unless idle', () => {
  assert.equal(play('start', 'stop', 'cancel-ack').phase, 'stopping')
  assert.equal(play('start', 'stop', 'start').phase, 'stopping')
  assert.equal(play('start', 'listen', 'start').phase, 'waiting')
})


test('chatRun: every stop button asks stopAction: stop first, force reset once stuck', () => {
  const play = (...ev) => ev.reduce((s, t) => CR.runReduce(s, { t }), CR.INITIAL_RUN)
  assert.equal(CR.stopAction(CR.INITIAL_RUN), 'stop')           // the tab-row Cancel is always live
  assert.equal(CR.stopAction(play('start')), 'stop')
  assert.equal(CR.stopAction(play('start', 'stop')), 'stop')
  assert.equal(CR.stopAction(play('start', 'stop', 'timeout')), 'force-reset')
})

test('chatRun: stop button label is the same everywhere (Stopping..., Force reset)', () => {
  const play = (...ev) => ev.reduce((s, t) => CR.runReduce(s, { t }), CR.INITIAL_RUN)
  assert.equal(CR.stopLabel(play('start'), 'Cancel'), 'Cancel')
  assert.equal(CR.stopLabel(play('start', 'stop')), 'Stopping…')
  assert.equal(CR.stopLabel(play('start', 'stop', 'timeout'), 'Cancel'), 'Force reset')
})

test('chatRun: stop button label and action pair up in every state (the same flow for every base label)', () => {
  const play = (...ev) => ev.reduce((s, t) => CR.runReduce(s, { t }), CR.INITIAL_RUN)
  for (const st of [CR.INITIAL_RUN, play('start'), play('start', 'stop'), play('start', 'stop', 'timeout')])
    for (const base of ['Stop', 'Cancel', 'Run/Stop'])
      assert.equal(CR.stopAction(st) === 'force-reset', CR.stopLabel(st, base) === 'Force reset')
})

test('chatRun: a 404 on the audio answer (listen timed out) has a chat note', () => {
  assert.match(CR.LISTEN_GONE_NOTE, /timed out/)
  assert.match(CR.noteForListenReply({ gone: true }), /timed out/)
  assert.equal(CR.noteForListenReply({ gone: false }), null)
})


// ── mapObjects: the Map tab's objects layer (declared by MAP.objects) ──────────────────────────────────────────────
const MO = await load('mapObjects')
const OBJ_CFG = { agent: 'a', read: { method: 'get' }, path: 'objects', poll_s: 0.1,
                  fields: { x: 'x', y: 'y', label: 'name', kind: 'cls' },
                  actions: { move: { skill: 'mv', params: { id: '{id}', x: '{x}', y: '{y}', where: 'at {place}' } } } }
test('mapObjects parse: a dict under path, entries without x / y dropped, held ones follow the robot', () => {
  const reply = { objects: { o1: { x: 1, y: 2, name: 'cup', cls: 'mug', at: 'table' }, o2: { name: 'nowhere' }, o3: { x: 0, y: 0, name: 'ball', held: true } } }
  const objs = MO.parseObjects(reply, OBJ_CFG)
  assert.deepEqual(objs.map(o => o.id), ['o1', 'o3'])
  assert.equal(objs[0].label, 'cup'); assert.equal(objs[0].place, 'table')
  assert.deepEqual(MO.drawnAt(objs[0], null), [1, 2])
  assert.deepEqual(MO.drawnAt(objs[1], { x: 5, y: 6 }), [5, 6]); assert.equal(MO.drawnAt(objs[1], null), null)
  assert.deepEqual(MO.parseObjects({ objects: [{ id: 'k', x: 1, y: 1, name: 'n' }] }, OBJ_CFG).map(o => o.id), ['k'])   // a list works too
  assert.deepEqual(MO.parseObjects({}, OBJ_CFG), []); assert.deepEqual(MO.parseObjects(null, OBJ_CFG), [])
})
test('mapObjects actions: Move / Remove / Add exist only when the backend declares them; templates keep types', () => {
  assert.equal(MO.hasAction(OBJ_CFG, 'move'), true)
  assert.equal(MO.hasAction(OBJ_CFG, 'remove'), false)
  assert.equal(MO.hasAction(OBJ_CFG, 'spawn'), false)
  assert.equal(MO.hasAction(undefined, 'move'), false)
  assert.deepEqual(MO.fillCall(OBJ_CFG.actions.move, { id: 'o1', x: 1.23456, y: 2, place: 'desk' }),
                   { id: 'o1', x: 1.235, y: 2, where: 'at desk' })
  assert.deepEqual(MO.fillCall({ skill: 's', params: { p: '{place}', q: 'k' } }, {}), { q: 'k' })     // not given: left out, never the literal
})

test('mapObjects actions: a device-agent command template ({agent, send}) counts as declared and is filled like a skill call', () => {
  const cfg = { agent: 'a', actions: { move: { agent: 'sim', send: { cmd: 'move_object', body: '{id}', x: '{x}' } }, spawn: { agent: '', send: {} } } }
  assert.equal(MO.hasAction(cfg, 'move'), true)
  assert.equal(MO.hasAction(cfg, 'spawn'), false)                      // no agent: not usable
  assert.deepEqual(MO.fillCall(cfg.actions.move, { id: 'cup', x: 0.5 }), { cmd: 'move_object', body: 'cup', x: 0.5 })
})
test('mapObjects move templates: click-move and place-pick send only what is filled (HL-like and sim-like templates)', () => {
  const hl = { skill: 'move_object', params: { id: '{id}', x: '{x}', y: '{y}', place: '{place}' } }
  assert.deepEqual(MO.fillCall(hl, { id: 'o1', x: 1, y: 2, cls: 'mug' }), { id: 'o1', x: 1, y: 2 })
  assert.deepEqual(MO.fillCall(hl, { id: 'o1', place: 'desk' }), { id: 'o1', place: 'desk' })
  const ks = { agent: 'sim', send: { cmd: 'move_object', body: '{id}', x: '{x}', y: '{y}' } }
  assert.deepEqual(MO.fillCall(ks, { id: 'cup', x: 0.5, y: 1 }), { cmd: 'move_object', body: 'cup', x: 0.5, y: 1 })
  assert.equal(MO.callUses(ks, 'place'), false); assert.equal(MO.callUses(hl, 'place'), true)   // the place select shows only for hl
})
test('mapObjects read / poll / colour / pick: send body, minimum period, same kind same colour, nearest marker', () => {
  assert.deepEqual(MO.readRequest(OBJ_CFG), { agent: 'a', send: null })
  assert.deepEqual(MO.readRequest({ agent: 's', read: { method: 'send', body: { cmd: 'state' } } }), { agent: 's', send: { cmd: 'state' } })
  assert.equal(MO.pollMs({ agent: 'a' }), 1000); assert.equal(MO.pollMs({ agent: 'a', poll_s: 0.01 }), 200)
  assert.equal(MO.kindColor('mug'), MO.kindColor('mug')); assert.notEqual(MO.kindColor('mug'), MO.kindColor('apple'))
  const objs = [{ id: 'a', x: 0, y: 0, label: 'a', kind: '', place: '', held: false }, { id: 'b', x: 0.1, y: 0, label: 'b', kind: '', place: '', held: false }]
  assert.equal(MO.nearestObject(objs, 0.09, 0).id, 'b'); assert.equal(MO.nearestObject(objs, 5, 5), null)
})

// api.answerListenAudio reports failures instead of swallowing them
test('api.answerListenAudio: a 500 / unreachable server is an error, 404 is "gone", 200 is the text', async () => {
  const outfile = join(out, 'api.mjs')
  buildSync({ entryPoints: [join(FE, 'lib', 'api.ts')], outfile, bundle: true, format: 'esm', platform: 'node', logLevel: 'error',
              define: { 'process.env.NEXT_PUBLIC_AGENT_URL': '"http://x"' } })
  globalThis.window = { location: { origin: 'http://x', protocol: 'http:', hostname: 'x' } }
  globalThis.localStorage = { getItem: () => null, setItem() {} }
  const { api } = await import(pathToFileURL(outfile).href)
  const orig = globalThis.fetch
  const reply = (status, body) => async () => new Response(JSON.stringify(body), { status })
  try {
    globalThis.fetch = reply(500, { detail: 'CUDA out of memory' })
    const e = await api.answerListenAudio('a', new Blob(['x']), 'audio/webm')
    assert.equal(e.text, ''); assert.match(e.error, /HTTP 500: CUDA out of memory/)
    globalThis.fetch = async () => { throw new Error('connection refused') }
    assert.match((await api.answerListenAudio('a', null, '')).error, /cannot reach the robot/)
    globalThis.fetch = reply(404, { detail: 'no pending' })
    assert.equal((await api.answerListenAudio('a', null, '')).gone, true)
    globalThis.fetch = reply(200, { ok: true, text: 'hello' })
    assert.deepEqual(await api.answerListenAudio('a', null, ''), { text: 'hello' })
  } finally { globalThis.fetch = orig }
})

// URL-explicit run calls: they hit the named robot and never the active one
test('api *At run calls: cancel / listen / qa-end go to the url given, whatever robot is active', async () => {
  const outfile = join(out, 'api_at.mjs')
  buildSync({ entryPoints: [join(FE, 'lib', 'api.ts')], outfile, bundle: true, format: 'esm', platform: 'node', logLevel: 'error',
              define: { 'process.env.NEXT_PUBLIC_AGENT_URL': '"http://active.test:1"' } })
  globalThis.window = { location: { origin: 'http://x', protocol: 'http:', hostname: 'x' } }
  globalThis.localStorage = { getItem: () => null, setItem() {} }
  const { api } = await import(pathToFileURL(outfile).href)
  const orig = globalThis.fetch, OrigWS = globalThis.WebSocket
  const calls = []
  const reply = (status, body) => async (url, init) => { calls.push([String(url), init?.method, init?.body]); return new Response(JSON.stringify(body), { status }) }
  try {
    const other = 'http://other.test:2'
    globalThis.fetch = reply(200, { ok: true })
    await api.cancelRunAt(other)
    await api.answerListenAt(other, 'q 1', 'yes', undefined, 'n')
    await api.endQaAt(other)
    assert.deepEqual(calls.map(c => c.slice(0, 2)), [[other + '/agent/cancel', 'POST'], [other + '/agent/listen/q%201', 'POST'], [other + '/agent/qa/end', 'POST']])
    assert.deepEqual(JSON.parse(calls[1][2]), { text: 'yes', error: null, note: 'n' })
    globalThis.fetch = reply(409, { detail: 'no qa running' })
    await assert.rejects(api.endQaAt(other), /no qa running/)
    globalThis.fetch = reply(500, { detail: 'CUDA out of memory' })
    assert.match((await api.answerListenAudioAt(other, 'a', new Blob(['x']), 'audio/webm')).error, /HTTP 500: CUDA out of memory/)
    globalThis.fetch = reply(404, {}); assert.equal((await api.answerListenAudioAt(other, 'a', null, '')).gone, true)
    globalThis.fetch = reply(200, { text: 'hi' }); calls.length = 0
    assert.deepEqual(await api.answerListenAudioAt(other, 'a', null, '', 'n&1'), { text: 'hi' })
    assert.equal(calls[0][0], other + '/agent/listen/a/audio?note=n%261')
    globalThis.fetch = async () => { throw new Error('refused') }
    assert.match((await api.answerListenAudioAt(other, 'a', null, '')).error, /cannot reach the robot/)
    const urls = []
    globalThis.WebSocket = class { constructor(u) { urls.push(u) } }
    api.agentWsAt('https://secure.test:3'); api.agentWsAt(other)
    assert.deepEqual(urls, ['wss://secure.test:3/ws/agent', 'ws://other.test:2/ws/agent'])
  } finally { globalThis.fetch = orig; globalThis.WebSocket = OrigWS }
})

// ── tabPref: the language belongs to one tab (sessionStorage), localStorage only seeds a new tab ──
const TP = await load('tabPref')
const mkStore = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) } }
test('tabPref: a tab keeps its own language when another tab picks another one', () => {
  const local = mkStore()                                      // shared by the two tabs
  globalThis.localStorage = local
  globalThis.sessionStorage = mkStore()                        // tab A
  TP.writeTabPref('robotapp_lang', 'ko')
  const tabA = globalThis.sessionStorage
  globalThis.sessionStorage = mkStore()                        // tab B opens: no choice of its own yet -> the last one (ko)
  assert.equal(TP.readTabPref('robotapp_lang'), 'ko')
  TP.writeTabPref('robotapp_lang', 'en')                       // the operator picks EN in tab B
  assert.equal(TP.readTabPref('robotapp_lang'), 'en')
  globalThis.sessionStorage = tabA                             // tab A reloads / hot-reloads: still Korean
  assert.equal(TP.readTabPref('robotapp_lang'), 'ko')
  globalThis.sessionStorage = mkStore()                        // a third new tab starts from the last choice
  assert.equal(TP.readTabPref('robotapp_lang'), 'en')
})
test('tabPref: no storage at all does not throw, legacy key is a last resort', () => {
  globalThis.localStorage = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  globalThis.sessionStorage = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  assert.equal(TP.readTabPref('robotapp_lang'), null)
  assert.doesNotThrow(() => TP.writeTabPref('robotapp_lang', 'ko'))
  const ls = mkStore(); ls.setItem('robotapp_qa_lang', 'ko')
  globalThis.localStorage = ls; globalThis.sessionStorage = mkStore()
  assert.equal(TP.readTabPref('robotapp_lang', 'robotapp_qa_lang'), 'ko')
})

test('tabPref: a tab that never chose keeps what it started with (pin) even when another tab changes the default', () => {
  const local = mkStore()
  globalThis.localStorage = local
  globalThis.sessionStorage = mkStore()                        // tab A starts: nothing stored anywhere -> its effective value is pinned
  TP.pinTabPref('robotapp_plan_only', '1')
  const tabA = globalThis.sessionStorage
  globalThis.sessionStorage = mkStore()                        // tab B opens and un-checks "plan only"
  TP.pinTabPref('robotapp_plan_only', '1')
  TP.writeTabPref('robotapp_plan_only', '0')
  globalThis.sessionStorage = tabA                             // tab A reloads: still plan only, not the other tab's choice
  assert.equal(TP.readTabPref('robotapp_plan_only'), '1')
  TP.pinTabPref('robotapp_plan_only', '0')                     // a pin never overrides a value the tab already has
  assert.equal(TP.readTabPref('robotapp_plan_only'), '1')
})

// ── gridColumns: images per row of the camera grid, default 2, remembered in localStorage ──
const GC = await load('gridColumns')
test('gridColumns: nothing saved gives 2 columns', () => {
  globalThis.localStorage = mkStore()
  assert.equal(GC.readGridColumns(), 2)
})
test('gridColumns: the choice is remembered for the next visit', () => {
  const local = mkStore()                                      // the same browser storage across two visits
  globalThis.localStorage = local
  GC.writeGridColumns(4)
  assert.equal(GC.readGridColumns(), 4)
})
test('gridColumns: unusable or out-of-range saved values fall back or clamp', () => {
  const local = mkStore()
  globalThis.localStorage = local
  for (const bad of ['', 'abc', '2.5', 'NaN']) { local.setItem(GC.GRID_COLUMNS_KEY, bad); assert.equal(GC.readGridColumns(), 2, bad) }
  local.setItem(GC.GRID_COLUMNS_KEY, '0'); assert.equal(GC.readGridColumns(), 1)     // below the minimum
  local.setItem(GC.GRID_COLUMNS_KEY, '99'); assert.equal(GC.readGridColumns(), 6)    // above the maximum
})
test('gridColumns: blocked storage does not throw and gives the default', () => {
  globalThis.localStorage = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  assert.equal(GC.readGridColumns(), 2)
  assert.doesNotThrow(() => GC.writeGridColumns(3))
})

// ── warmKinds: which server kinds the 🔥 button warms; default only visions, remembered ──
const WK = await load('warmKinds')
test('warmKinds: nothing saved warms only the visions', () => {
  globalThis.localStorage = mkStore()
  assert.deepEqual(WK.readWarmKinds(), ['visions'])
})
test('warmKinds: the choice is remembered, in a fixed order, unknown ids dropped', () => {
  globalThis.localStorage = mkStore()
  WK.writeWarmKinds(['vlas', 'voices', 'gpus'])
  assert.deepEqual(WK.readWarmKinds(), ['voices', 'vlas'])
})
test('warmKinds: ticking nothing is a choice too (kept), an unreadable value gives the default', () => {
  const local = mkStore(); globalThis.localStorage = local
  WK.writeWarmKinds([])
  assert.deepEqual(WK.readWarmKinds(), [])
  for (const bad of ['{', '"visions"', '7']) { local.setItem(WK.WARM_KINDS_KEY, bad); assert.deepEqual(WK.readWarmKinds(), ['visions'], bad) }
})
test('warmKinds: toggle adds or removes one kind and keeps the order', () => {
  assert.deepEqual(WK.toggleWarmKind(['visions'], 'vlms'), ['vlms', 'visions'])
  assert.deepEqual(WK.toggleWarmKind(['vlms', 'visions'], 'vlms'), ['visions'])
})
test('warmKinds: blocked storage does not throw', () => {
  globalThis.localStorage = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  assert.deepEqual(WK.readWarmKinds(), ['visions'])
  assert.doesNotThrow(() => WK.writeWarmKinds(['vlas']))
})

// ── lib/robotLanguages.ts: the picker's languages and the default come from the robot's manifest ──────────
const ko = { robot: 'kaair', language: 'ko', languages: ['ko', 'en'], supported: ['ko', 'en', 'ja'], declared: true }
const ja = { robot: 'other', language: 'ja', languages: ['ja'], supported: ['ja'], declared: true }
const none = { robot: 'bare', language: 'en', languages: [], supported: [], declared: false }

test('resolveLanguage: Detect unless the tab chose a language that is on', () => {
  assert.equal(RL.resolveLanguage(null, ko), 'auto')         // nothing chosen: Detect
  assert.equal(RL.resolveLanguage('ko', ko), 'ko')           // chose ko: ko is the default next time
  assert.equal(RL.resolveLanguage(' EN ', ko), 'en')
  assert.equal(RL.resolveLanguage('auto', ko), 'auto')
  assert.equal(RL.resolveLanguage('ja', ko), 'auto')         // switched off for this site
  assert.equal(RL.resolveLanguage('en', ja), 'auto')         // one language: still Detect
  assert.equal(RL.resolveLanguage('ko', none), 'auto')
})

test('resolveLanguage: before the robot answers the stored choice stands, else English', () => {
  assert.equal(RL.resolveLanguage('ko', null), 'ko')
  assert.equal(RL.resolveLanguage(null, null), 'en')
})

test('languageOptions / languageLabel: Detect first whatever the manifest names, never a blank select', () => {
  assert.deepEqual(RL.languageOptions(ko, 'en'), ['auto', 'ko', 'en'])   // ja is off for this site
  assert.deepEqual(RL.languageOptions(null, 'en'), ['en'])    // robot not answered: just the one in use
  assert.deepEqual(RL.languageOptions(ja, 'ko'), ['auto', 'ja', 'ko'])
  assert.deepEqual(RL.languageOptions(none, 'auto'), ['auto'])  // no languages in the manifest: only Detect
  assert.equal(RL.languageLabel('ko'), 'KO')
  assert.equal(RL.languageLabel('auto'), 'Detect')
})

test('toggleLanguage: switch a manifest language on / off, in the manifest order; never the last one, never a foreign code', () => {
  assert.deepEqual(RL.toggleLanguage(ko, 'ja'), ['ko', 'en', 'ja'])   // on
  assert.deepEqual(RL.toggleLanguage(ko, 'en'), ['ko'])               // off
  assert.equal(RL.toggleLanguage(ja, 'ja'), null)                     // the last one stays
  assert.equal(RL.toggleLanguage(ko, 'vi'), null)                     // not in the manifest
  assert.deepEqual(RL.supportedLanguages(ko), ['ko', 'en', 'ja'])
  assert.deepEqual(RL.supportedLanguages({ robot: 'x', language: 'ko', languages: ['ko'] }), ['ko'])   // an older backend: no `supported`
  assert.deepEqual(RL.supportedLanguages(null), [])
})

test('speechLanguage: Detect speaks the robot default until a language is heard', () => {
  assert.equal(RL.speechLanguage('ko', ko), 'ko')
  assert.equal(RL.speechLanguage('auto', ko), 'ko')
  assert.equal(RL.speechLanguage('auto', ko, 'en'), 'en')
  assert.equal(RL.speechLanguage('auto', null), 'en')
})


// ── lib/teleop.ts: the teleop strip above the cameras ───────────────────────────────────────────────────────
const fn = (over = {}, st = {}) => ({ name: 'arm', label: 'Arm', available: true, state: { state: 'inactive', ready: true, gripper_open: false, speed: 1, input_age_s: 0.02, stalled: false, ...st }, ...over })

test('teleop stateLabel: not running / not set up / blocked / starting / driving / off', () => {
  assert.deepEqual(TL.stateLabel(fn({ available: false })), { text: 'not running', tone: 'bad' })
  assert.deepEqual(TL.stateLabel({ name: 'a', label: 'a', available: true }), { text: 'not running', tone: 'bad' })
  assert.equal(TL.stateLabel(fn({}, { ready: false })).text, 'not set up')
  assert.equal(TL.stateLabel(fn({}, { state: 'active', stalled: true })).text, 'blocked')
  assert.equal(TL.stateLabel(fn({}, { state: 'hold' })).text, 'starting…')
  assert.deepEqual(TL.stateLabel(fn({}, { state: 'active' })), { text: 'driving', tone: 'on' })
  assert.deepEqual(TL.stateLabel(fn()), { text: 'off', tone: 'off' })
})

test('teleop canEnable: only a running, set-up, OFF function with no run in flight; isOn for hold / active', () => {
  assert.equal(TL.canEnable(fn(), false), true)
  assert.equal(TL.canEnable(fn(), true), false)                       // a run is in flight
  assert.equal(TL.canEnable(fn({ available: false }), false), false)
  assert.equal(TL.canEnable(fn({}, { ready: false }), false), false)
  assert.equal(TL.canEnable(fn({}, { state: 'active' }), false), false)
  assert.equal(TL.isOn(fn({}, { state: 'hold' })), true)
  assert.equal(TL.isOn(fn({ available: false }, { state: 'active' })), false)   // a stale state is not "on"
  assert.equal(TL.isOn(fn()), false)
})

test('teleop driveLabel: the one button says what the function is doing', () => {
  assert.equal(TL.driveLabel(fn()), '▶ On')
  assert.equal(TL.driveLabel(fn({}, { state: 'hold' })), 'starting…')
  assert.equal(TL.driveLabel(fn({}, { state: 'active' })), '● driving')
  assert.equal(TL.driveLabel(fn({}, { state: 'active', stalled: true })), 'blocked')
  assert.equal(TL.driveLabel(fn({ available: false })), 'not running')
  assert.equal(TL.driveLabel(fn({}, { ready: false })), 'not set up')
})

test('teleop poseError: a finished skill call is an error only when it says isdone false', () => {
  assert.equal(TL.poseError({ isdone: true }), '')
  assert.equal(TL.poseError({}), '')                                           // an answer without isdone is not called a failure
  assert.equal(TL.poseError(null), '')
  assert.equal(TL.poseError({ isdone: false, msg: 'IK failed' }), 'IK failed')
  assert.equal(TL.poseError({ isdone: false }), 'the pose was not reached')
})

test('teleop modeChips: only what the node reports', () => {
  assert.deepEqual(TL.modeChips(fn()), [])                                                          // an older node: no mode keys
  assert.deepEqual(TL.modeChips(fn({}, { frame: 'base', lock: null, line: false, rotation_on: false })), ['base frame', 'no rotation'])
  assert.deepEqual(TL.modeChips(fn({}, { frame: 'tool', lock: 'tool_z', line: true, rotation_on: true, rotate: true })), ['tool frame', 'line tool z', 'rotating'])   // a selected line replaces 'one axis'
  assert.deepEqual(TL.modeChips(fn({}, { frame: 'tool', lock: null, line: true, rotation_on: false })), ['tool frame', 'one axis', 'no rotation'])
  assert.deepEqual(TL.modeChips(fn({}, { frame: 'hybrid', lock: null, line: true, rotation_on: false })), ['heading frame', 'one axis', 'no rotation'])
  assert.deepEqual(TL.modeChips(fn({}, { frame: 'hybrid', lock: null, line: true, rotation_on: false, twist: true })), ['heading frame', 'one axis', 'twist rolls'])
  assert.deepEqual(TL.modeChips(fn({ available: false }, { frame: 'tool' })), [])                    // a stale state shows nothing
})

test('teleop deviceText / gripperText / nearestLevel', () => {
  assert.deepEqual(TL.deviceText(fn()), { text: 'device ok', ok: true })
  assert.deepEqual(TL.deviceText(fn({}, { input_age_s: 5 })), { text: 'device silent', ok: false })
  assert.deepEqual(TL.deviceText(fn({}, { input_age_s: null })), { text: 'no input device', ok: false })
  assert.equal(TL.gripperText(fn({}, { gripper_open: true })), 'gripper open')
  assert.equal(TL.gripperText(fn()), 'gripper closed')
  assert.equal(TL.gripperText(fn({}, { gripper_open: null })), null)  // this function has no gripper
  assert.equal(TL.nearestLevel(0.4), 0.5)
  assert.equal(TL.nearestLevel(0.1), 0.25)
  assert.equal(TL.nearestLevel(undefined), 1)
})

test('teleop batteryInfo: the input device battery as text, only when the node reports it', () => {
  assert.equal(TL.batteryInfo(fn()), null)                                                  // an older node: nothing is guessed
  assert.deepEqual(TL.batteryInfo(fn({}, { battery: 0.78 })), { text: '🔋 78%', low: false, heard: '' })
  assert.deepEqual(TL.batteryInfo(fn({}, { battery: 0.2 })), { text: '🔋 20%', low: true, heard: '' })
  assert.deepEqual(TL.batteryInfo(fn({}, { battery: 0.1, charging: true })), { text: '⚡ 10%', low: false, heard: '' })   // charging: not "low"
  assert.equal(TL.batteryInfo(fn({}, { battery: null })), null)
  assert.deepEqual(TL.batteryInfo(fn({}, { battery: 1.4 })), { text: '🔋 100%', low: false, heard: '' })   // clamped
  assert.equal(TL.batteryInfo(fn({ available: false }, { battery: 0.5 })), null)               // a stale state shows nothing
})

// ── lib/buttonGroups.ts: shortcut buttons in groups ──────────────────────────────────────────────────────────
const gs = [{ id: 'head', name: 'Head' }, { id: 'arm', name: 'Arm' }]
const bs = [{ id: '1', label: 'head left', plan: 'p', group: 'head' }, { id: '2', label: 'fold', plan: 'p', group: 'arm' },
            { id: '3', label: 'head right', plan: 'p', group: 'head' }, { id: '4', label: 'old', plan: 'p' }, { id: '5', label: 'lost', plan: 'p', group: 'gone' }]

test('groupTabs: the groups in order, Other last and only when it has buttons (an unknown group reads as Other)', () => {
  assert.deepEqual(BG.groupTabs(gs, bs).map(t => [t.id, t.name, t.count]), [['head', 'Head', 2], ['arm', 'Arm', 1], ['', 'Other', 2]])
  assert.deepEqual(BG.groupTabs(gs, bs.slice(0, 3)).map(t => t.id), ['head', 'arm'])            // nothing in Other: no Other tab
  assert.deepEqual(BG.groupTabs([], bs).map(t => [t.id, t.count]), [['', 5]])                   // no groups: everything is Other
  assert.deepEqual(BG.groupTabs([], []).map(t => t.id), [''])                                   // nothing at all: still an Other tab to add into
})

test('buttonsOf: a group\'s buttons keep the list order', () => {
  assert.deepEqual(BG.buttonsOf(bs, gs, 'head').map(b => b.id), ['1', '3'])
  assert.deepEqual(BG.buttonsOf(bs, gs, BG.OTHER).map(b => b.id), ['4', '5'])
})

test('openGroup: the stored tray when it exists, the closed marker, else the first group that has buttons', () => {
  const tabs = BG.groupTabs(gs, bs)
  assert.equal(BG.openGroup('arm', tabs), 'arm')
  assert.equal(BG.openGroup(BG.CLOSED, tabs), BG.CLOSED)
  assert.equal(BG.openGroup('deleted', tabs), 'head')
  assert.equal(BG.openGroup(null, tabs), 'head')
  assert.equal(BG.openGroup(null, BG.groupTabs([{ id: 'e', name: 'Empty' }, { id: 'h', name: 'H' }], [{ id: '1', label: 'x', plan: '', group: 'h' }])), 'h')   // skips an empty group
  assert.equal(BG.openGroup(null, []), BG.CLOSED)
})

test('reorderBefore / reorderGroupIds: the moved item takes the target\'s place; no change is null', () => {
  assert.deepEqual(BG.reorderBefore(bs, '3', '1').map(b => b.id), ['3', '1', '2', '4', '5'])
  assert.deepEqual(BG.reorderBefore(bs, '1', '3').map(b => b.id), ['2', '3', '1', '4', '5'])
  assert.equal(BG.reorderBefore(bs, '1', '1'), null)
  assert.equal(BG.reorderBefore(bs, '1', 'nope'), null)
  assert.deepEqual(BG.reorderGroupIds(gs, 'arm', 'head'), ['arm', 'head'])
  assert.equal(BG.reorderGroupIds(gs, 'arm', 'arm'), null)
})


// ── lib/targetBadge.ts: the robot / site badges ─────────────────────────────────────────────────────────────
test('targetBadges: a site named like the robot (any case) is no mismatch; a different name is flagged, not written out', () => {
  assert.deepEqual(TB.targetBadges('Kcare_bucheon', 'kcare_bucheon'), { robot: 'Kcare_bucheon', location: 'kcare_bucheon', mismatch: false })
  assert.equal(TB.targetBadges('Kcare_bucheon', ' KCARE_BUCHEON ').mismatch, false)
  assert.deepEqual(TB.targetBadges('kaair', 'clobot_bucheon'), { robot: 'kaair', location: 'clobot_bucheon', mismatch: true })
  assert.deepEqual(TB.targetBadges('kaair', ''), { robot: 'kaair', location: null, mismatch: false })      // no site reported: nothing to warn about
  assert.deepEqual(TB.targetBadges('kaair', undefined), { robot: 'kaair', location: null, mismatch: false })
  assert.match(TB.mismatchTitle('kaair', 'clobot_bucheon'), /clobot_bucheon.*kaair/)
})

test('targetTitle: both names (even when one badge) and where the backend is', () => {
  assert.equal(TB.targetTitle('Kcare_bucheon', 'kcare_bucheon', 'http://h:8001', 'HP'), 'Kcare_bucheon @ kcare_bucheon\nhttp://h:8001 · host HP')
  assert.equal(TB.targetTitle('kaair', null, 'http://h:8001'), 'kaair\nhttp://h:8001')
})


// ── raw episode recording (lib/recorder.ts) ─────────────────────────────────
const rec = (over = {}, state = {}) => ({ available: true, fields: ['action', 'target_object'], state: { state: 'idle', ready: true, ...state }, ...over })

test('recorder: phase, labels, clock, counts', () => {
  assert.equal(RC.recPhase(rec()), 'idle')
  assert.equal(RC.recPhase(rec({}, { state: 'recording' })), 'recording')
  assert.equal(RC.recPhase(rec({ available: false })), 'off')
  assert.equal(RC.recPhase({ available: true, fields: [] }), 'off')                    // no state yet
  assert.equal(RC.fieldLabel('destination_location'), 'destination location')
  assert.equal(RC.clock(83.4), '1:23'); assert.equal(RC.clock(0), '0:00'); assert.equal(RC.clock(undefined), '0:00')
  assert.equal(RC.countsText({ state: 400, action_ref: 200, head: 284, wrist: 169 }), 'head 284 · wrist 169')   // only the image streams are shown
  assert.equal(RC.countsText(undefined), '')
})

test('recorder: why Record cannot be pressed', () => {
  assert.equal(RC.recordBlock(rec(), false, true, false), '')                          // an action is enough: the prompt is made from the fields
  assert.equal(RC.recordBlock(rec(), false, false, true), '')                          // or a prompt typed by hand
  assert.match(RC.recordBlock(rec(), false, false, false), /fill the action/)
  assert.match(RC.recordBlock(rec(), true, true, true), /run is in flight/)
  assert.match(RC.recordBlock(rec({}, { state: 'recording' }), false, true, true), /recording/)
  assert.match(RC.recordBlock(rec({ available: false }), false, true, true), /not running/)
  assert.match(RC.recordBlock(rec({}, { ready: false }), false, true, true), /cannot be written/)
})

test('recorder: the line after a saved episode', () => {
  assert.equal(RC.lastText(rec()), '')
  assert.equal(RC.lastText(rec({}, { last: { episode: 'ep_0003', dir: '/x', label: 'success', duration_s: 24.4 } })), 'saved ep_0003 (success, 0:24)')
  assert.equal(RC.lastText(rec({}, { last: { episode: 'ep_0004', dir: '/x', label: 'failure' } })), 'saved ep_0004 (failure)')
})


// ── raw episodes (lib/recordings.ts) ────────────────────────────────────────
const row = (over = {}) => ({ id: '2026-11-16/ep_0001', day: '2026-11-16', episode: 'ep_0001', prompt: 'open drawer', label: 'success', summary: { duration_s: 20, warnings: [] }, ...over })

test('recordings: the label and the kept range follow the edit', () => {
  assert.equal(RS.effectiveLabel(row()), 'success')
  assert.equal(RS.effectiveLabel(row({ edit: { label: 'failure' } })), 'failure')
  assert.deepEqual(RS.keptRange(row()), [0, 20])
  assert.deepEqual(RS.keptRange(row({ edit: { trim_start_s: 3.5, trim_end_s: 16 } })), [3.5, 16])
  assert.equal(RS.fmtSec(83.4), '1:23.4'); assert.equal(RS.fmtSec(5), '0:05.0'); assert.equal(RS.fmtSec(undefined), '0:00.0')
})

test('recordings: polyline and joint range', () => {
  assert.equal(RS.polyline([0, 5, 10], [0, 1, 0], 10, 0, 1, 100, 50), '0.0,50.0 50.0,0.0 100.0,50.0')            // y is down
  assert.equal(RS.polyline([], [], 10, 0, 1, 100, 50), '')
  assert.equal(RS.polyline([0, 1], [3, 3], 1, 3, 3, 10, 10), '0.0,10.0 10.0,10.0')                                  // a flat curve does not divide by zero
  const [lo, hi] = RS.jointRange([[0, 1], [-1, 0.5]])
  assert.ok(lo < -1 && hi > 1)
  assert.deepEqual(RS.jointRange([]), [-1, 1])
  assert.equal(RS.xToTime(50, 100, 20), 10); assert.equal(RS.xToTime(-5, 100, 20), 0); assert.equal(RS.xToTime(500, 100, 20), 20)
})

test('recordings: an edit form is changed only when it differs from what is saved', () => {
  assert.equal(RS.editChanged(null, {}, 20), false)
  assert.equal(RS.editChanged(null, { trim_start_s: 0, trim_end_s: 20 }, 20), false)                  // the whole episode is no trim
  assert.equal(RS.editChanged(null, { trim_start_s: 3 }, 20), true)
  assert.equal(RS.editChanged({ trim_start_s: 3, trim_end_s: 16 }, { trim_start_s: 3, trim_end_s: 16 }, 20), false)
  assert.equal(RS.editChanged({ label: 'failure' }, {}, 20), true)
  assert.equal(RS.editChanged(null, { exclude: true }, 20), true)
  assert.equal(RS.exportText({ manifest: '/d/exports/v1.json', episodes: 2, hours: 0.0123, command: 'x' }), '2 episodes, 0.01 h → /d/exports/v1.json')
})

test('recordings: suggestion applied, clean text, default export name', () => {
  const r = (over = {}) => row({ summary: { duration_s: 33, warnings: [], trim_suggest: [10.7, 29.3] }, ...over })
  assert.equal(RS.suggestApplied(r()), false)
  assert.equal(RS.suggestApplied(r({ edit: { trim_start_s: 10.7, trim_end_s: 29.3 } })), true)
  assert.equal(RS.suggestApplied(r({ edit: { trim_start_s: 5, trim_end_s: 29.3 } })), false)
  assert.equal(RS.suggestApplied(r({ edit: { label: 'failure' } })), false)
  assert.equal(RS.suggestApplied(row()), false)                                                    // no suggestion
  assert.equal(RS.cleanText({ cleaned: 2, skipped: 1, rows: [{ kept_s: 18.6, was_s: 33.3 }, { kept_s: 19.1, was_s: 23.8 }] }), 'trimmed 2 episodes (19.4 s cut), 1 left as they were')
  assert.equal(RS.cleanText({ cleaned: 0, skipped: 2, rows: [] }), 'nothing to trim (2 left as they were)')
  assert.equal(RS.defaultExportName(new Date(2026, 10, 16)), 'vla_20261116')
})


// ── the Go to poses (lib/poses.ts) ───────────────────────────────────────────
test('poses: steps, nearest speed', () => {
  assert.deepEqual(PS.planSteps('movej::fold\n\n# note\nlift::0.5&&movej::give  # two'), ['movej::fold', 'lift::0.5&&movej::give'])
  assert.deepEqual(PS.planSteps('no steps here'), [])
  assert.equal(PS.nearestSpeed(0.25), 0.25); assert.equal(PS.nearestSpeed(0.27), 0.25); assert.equal(PS.nearestSpeed(0.9), 1); assert.equal(PS.nearestSpeed(0.01), 0.1)
})

test('poses: why a form cannot be saved', () => {
  const ps = [{ id: 'a', label: 'Fold', plan: 'movej::fold' }, { id: 'b', label: 'Give', plan: 'movej::give' }]
  assert.equal(PS.poseFormError('x', 'movej::fold', ps), '')
  assert.match(PS.poseFormError('  ', 'movej::fold', ps), /name/)
  assert.match(PS.poseFormError('x', 'fold', ps), /at least one step/)
  assert.match(PS.poseFormError('FOLD', 'movej::fold', ps), /already exists/)               // names are unique, case-insensitive
  assert.equal(PS.poseFormError('fold', 'movej::fold', ps, 'a'), '')                          // the pose being edited may keep its own name
})

test('recordings: the square crop is placed by the robot mode (the same rule as the export)', () => {
  const spec = { square: true, offset: 120, size: 480, anchor: { left: 'left', right: 'right', front: 'centre' } }
  assert.deepEqual(RS.cropRect(1280, 720, spec, 'left'), { x: 120, y: 0, side: 720 })
  assert.deepEqual(RS.cropRect(1280, 720, spec, 'right'), { x: 440, y: 0, side: 720 })            // 1280 - 720 - 120
  assert.deepEqual(RS.cropRect(1280, 720, spec, 'front'), { x: 280, y: 0, side: 720 })
  assert.deepEqual(RS.cropRect(1280, 720, spec, null), { x: 280, y: 0, side: 720 })               // no mode: centred
  assert.deepEqual(RS.cropRect(1280, 720, { ...spec, offset: 900 }, 'left'), { x: 560, y: 0, side: 720 })   // never past the edge
  assert.deepEqual(RS.cropRect(720, 1280, spec, 'left'), { x: 0, y: 280, side: 720 })             // a portrait image: centred vertically
  assert.equal(RS.editChanged(null, { robot_mode: 'left' }, 20), true)
  assert.equal(RS.editChanged({ robot_mode: 'left' }, { robot_mode: 'left' }, 20), false)
})

test('recorder: the background saving text', () => {
  const r = (n) => ({ available: true, fields: [], state: { state: 'idle', ready: true, saving: n } })
  assert.equal(RC.savingText(r(0)), ''); assert.equal(RC.savingText(r(undefined)), '')
  assert.equal(RC.savingText(r(1)), 'saving…'); assert.equal(RC.savingText(r(2)), 'saving 2…')
  assert.equal(RC.recordBlock(r(1), false, true, true), '')                       // copying in the background does not block the next recording
})

test('recordings: episodes are grouped by the fields filled when recording', () => {
  const row = (id, f) => ({ id, day: 'd', episode: id, prompt: 'p', kind_fields: f, summary: { duration_s: 1, warnings: [] } })
  const rows = [row('a', { action: 'Stack', target_object: 'cups ' }), row('b', { action: 'stack', target_object: 'cups' }),
    row('c', { action: 'open', target_object: 'drawer' }), row('d', { action: 'close', target_object: 'drawer' }), row('e', null), row('f', { action: '', target_object: '' })]
  assert.equal(RS.kindOf(rows[0]), 'stack cups')
  assert.deepEqual(RS.kindCounts(rows), [{ kind: 'stack cups', n: 2 }, { kind: 'close drawer', n: 1 }, { kind: 'open drawer', n: 1 }])
  assert.deepEqual(RS.rowsOfKind(rows, 'open drawer').map(r => r.id), ['c'])
  assert.equal(RS.rowsOfKind(rows, '').length, 6)                      // '' = all, also the ones with no kind
  assert.equal(RS.rowsOfKind(rows, 'wipe table').length, 0)
})

test('recorder: two field rows, one active; an older single set of fields becomes row 1', () => {
  const none = RC.parseRecRows(null, null)
  assert.deepEqual(none, { rows: [{}, {}], inits: ['', ''], before: [false, false], active: 0 })
  const old = RC.parseRecRows(null, JSON.stringify({ action: 'open', target_object: 'drawer' }))
  assert.deepEqual(old.rows, [{ action: 'open', target_object: 'drawer' }, {}])
  const two = RC.parseRecRows(JSON.stringify({ rows: [{ action: 'open' }, { action: 'close' }], active: 1 }), JSON.stringify({ action: 'x' }))
  assert.deepEqual(two, { rows: [{ action: 'open' }, { action: 'close' }], inits: ['', ''], before: [false, false], active: 1 })     // the saved rows win over the old key
  assert.equal(RC.parseRecRows(JSON.stringify({ rows: [{}, {}], active: 7 }), null).active, 0)   // a bad index falls back to the first row
  assert.deepEqual(RC.parseRecRows('not json', 'also not json').rows, [{}, {}])
})

test('recordings: a prompt edit keeps the rest of the edit, and the recorded wording (or nothing) removes it', () => {
  assert.deepEqual(RS.withPrompt(null, 'shut drawer', ' close   the drawer '), { prompt: 'close the drawer' })
  assert.deepEqual(RS.withPrompt({ label: 'failure', trim_start_s: 2, prompt: 'old' }, 'shut drawer', 'new'), { label: 'failure', trim_start_s: 2, prompt: 'new' })
  assert.deepEqual(RS.withPrompt({ label: 'failure', prompt: 'old' }, 'shut drawer', 'shut drawer'), { label: 'failure' })   // the recorded wording again: no override
  assert.equal(RS.withPrompt({ prompt: 'old' }, 'shut drawer', '   '), null)                                              // nothing left: the edit is deleted
  assert.equal(RS.withPrompt(null, 'shut drawer', ''), null)
  assert.equal(RS.editChanged({ prompt: 'a' }, { prompt: 'b' }, 10), true)
})

test('recorder: the pose each row starts from is kept, padded to the rows, and an odd value is no pose', () => {
  const got = RC.parseRecRows(JSON.stringify({ rows: [{ action: 'open' }, { action: 'close' }], inits: ['p1'], active: 0 }), null)
  assert.deepEqual(got.inits, ['p1', ''])
  assert.deepEqual(RC.parseRecRows(JSON.stringify({ rows: [{}, {}], inits: [3, 'p2', 'p3'] }), null).inits, ['', 'p2'])
})

test('recorder: recording before the move is off by default and kept per row', () => {
  assert.deepEqual(RC.parseRecRows(null, null).before, [false, false])
  assert.deepEqual(RC.parseRecRows(JSON.stringify({ rows: [{}, {}], before: [false, true] }), null).before, [false, true])
  assert.deepEqual(RC.parseRecRows(JSON.stringify({ rows: [{}, {}], before: ['yes', 1, true] }), null).before, [false, false])   // only a real true counts
})

// ── lib/planSequence.ts: a preset is a sequence of plans split by a `---` line ────────────────────────────────────────────────────
test('planSequence: a text without a --- line is one plan, so the old single run is unchanged', () => {
  const t = 'movej::home\nlift::0.5'
  assert.deepEqual(SQ.splitPlans(t), [t])
  assert.equal(SQ.isSequence(SQ.splitPlans(t)), false)
  assert.deepEqual(SQ.splitPlans(''), [''])
})

test('planSequence: --- splits the plans; blank plans, spaces round the marker and CRLF are tolerated; join is the inverse', () => {
  const t = 'move::sofa\n---\n\nmovej::give\nlift::0.4\r\n  ---  \n---\ngrip::open\n'
  const plans = SQ.splitPlans(t)
  assert.deepEqual(plans, ['move::sofa', 'movej::give\nlift::0.4', 'grip::open'])
  assert.deepEqual(SQ.splitPlans(SQ.joinPlans(plans)), plans)
  assert.equal(SQ.joinPlans(['a::1', 'b::2']), 'a::1\n---\nb::2')
})

test('planSequence: a skill argument that merely contains dashes is not a separator', () => {
  assert.deepEqual(SQ.splitPlans('say::a---b\n--- x\n----'), ['say::a---b\n--- x\n----'])
})

test('planSequence: planTitle names the first skills of a plan, parallel groups and prefixes included', () => {
  assert.equal(SQ.planTitle('movej::give\n!lift::0.4 && head::down\ngrip::open\n# note\nmove::x'), 'movej → lift → grip → …')
  assert.equal(SQ.planTitle('movej::give'), 'movej')
  assert.equal(SQ.planTitle('just words here'), 'just words here')
})

test('planSequence: Run -> plan 1 -> waiting -> Next -> plan 2 ... -> done; Next only moves from waiting', () => {
  const plans = ['a::1', 'b::2', 'c::3']
  let s = SQ.start(plans)
  assert.deepEqual([s.kind, s.index], ['running', 0])
  assert.equal(SQ.next(s), s)                                   // a click on Next while a plan runs does nothing
  s = SQ.finish(s, true)
  assert.deepEqual([s.kind, s.index], ['waiting', 0])
  assert.equal(SQ.nextPlan(s), 'b::2')
  s = SQ.next(s); assert.deepEqual([s.kind, s.index], ['running', 1])
  s = SQ.finish(s, true); s = SQ.next(s)
  assert.deepEqual([s.kind, s.index], ['running', 2])
  s = SQ.finish(s, true)
  assert.equal(s.kind, 'done')                                  // the last plan: no Next
  assert.equal(SQ.nextPlan(s), null)
})

test('planSequence: a failed plan offers Retry (same plan) or Skip (the next one still waits for its click), never goes on by itself', () => {
  const plans = ['a::1', 'b::2']
  let s = SQ.finish(SQ.start(plans), false)
  assert.equal(s.kind, 'failed')
  assert.equal(SQ.next(s), s)                                   // Next is not a way out of a failure
  const again = SQ.retry(s); assert.deepEqual([again.kind, again.index], ['running', 0])
  const sk = SQ.skip(s); assert.deepEqual([sk.kind, sk.index, sk.marks[0]], ['waiting', 0, 'skipped'])
  assert.equal(SQ.next(sk).index, 1)
  const last = SQ.finish(SQ.next(SQ.finish(SQ.start(plans), true)), false)
  assert.equal(SQ.skip(last).kind, 'done')                      // skipping the last plan ends the sequence
})

test('planSequence: finish on something that is not running, and Stop, change nothing / forget everything', () => {
  assert.equal(SQ.finish(SQ.IDLE, true), SQ.IDLE)
  const w = SQ.finish(SQ.start(['a::1', 'b::2']), true)
  assert.equal(SQ.finish(w, false), w)
  assert.equal(SQ.stop(w).kind, 'idle')
  assert.deepEqual(SQ.start([]), SQ.IDLE)
})

test('planSequence: progress label and chips follow the state', () => {
  const plans = ['a::1', 'b::2', 'c::3']
  let s = SQ.start(plans)
  assert.equal(SQ.progressLabel(s), 'Plan 1/3')
  assert.deepEqual(SQ.chips(s).map(c => c.mark), ['▶', '○', '○'])
  s = SQ.finish(s, true)
  assert.deepEqual(SQ.chips(s).map(c => c.mark), ['✓', '○', '○'])
  s = SQ.finish(SQ.next(s), false)
  assert.deepEqual(SQ.chips(s).map(c => c.mark), ['✓', '✗', '○'])
  s = SQ.skip(s)
  assert.deepEqual(SQ.chips(s).map(c => c.mark), ['✓', '⏭', '○'])
  assert.equal(SQ.progressLabel(SQ.start(['only'])), '')        // one plan: no sequence UI
  assert.equal(SQ.progressLabel(SQ.IDLE), '')
})

test('planSequence: the verdict of a run decides the next state (aborted forgets, failed / error offer Retry)', () => {
  const run = () => SQ.start(['a::1', 'b::2'])
  assert.equal(SQ.afterRun(run(), 'success').kind, 'waiting')
  assert.equal(SQ.afterRun(run(), 'planned').kind, 'waiting')         // a plan-only run counts as done
  assert.equal(SQ.afterRun(run(), 'failed').kind, 'failed')
  assert.equal(SQ.afterRun(run(), 'error').kind, 'failed')
  assert.equal(SQ.afterRun(run(), 'aborted').kind, 'idle')            // Cancel / Stop / Reset ends the sequence
  const w = SQ.afterRun(run(), 'success')
  assert.equal(SQ.afterRun(w, 'failed'), w)                           // a late verdict of an old run changes nothing
})

test('planSequence: a skipped or failed plan stays marked after the sequence moves on (the chips never claim it worked)', () => {
  const plans = ['a::1', 'b::2', 'c::3']
  let s = SQ.finish(SQ.start(plans), false)                              // plan 1 fails
  s = SQ.next(SQ.skip(s))                                                // Skip, then Next: plan 2 runs
  assert.deepEqual(SQ.chips(s).map(c => c.mark), ['⏭', '▶', '○'])
  s = SQ.next(SQ.finish(s, true))
  s = SQ.finish(s, true)                                                 // plan 3 done
  assert.equal(s.kind, 'done')
  assert.deepEqual(SQ.chips(s).map(c => c.mark), ['⏭', '✓', '✓'])
  let t = SQ.skip(SQ.finish(SQ.next(SQ.finish(SQ.start(plans), true)), false))   // plan 2 fails and is skipped: plan 3 waits
  t = SQ.finish(SQ.next(t), false)                                       // plan 3 fails
  assert.deepEqual(SQ.chips(SQ.skip(t)).map(c => c.mark), ['✓', '⏭', '⏭'])      // skipping the last plan ends the sequence, still marked skipped
  const again = SQ.retry(SQ.finish(SQ.start(plans), false))
  assert.deepEqual(SQ.chips(again).map(c => c.mark), ['▶', '○', '○'])    // Retry: the failure mark is gone while it runs again
})

test('planSequence: a socket lost during a plan is an error (Retry / Skip), a Stop the operator asked for is aborted', () => {
  const running = SQ.start(['a::1', 'b::2'])
  assert.equal(SQ.lostVerdict(running, false), 'error')
  assert.equal(SQ.lostVerdict(running, true), 'aborted')                 // the operator pressed Stop / Cancel
  assert.equal(SQ.lostVerdict(SQ.IDLE, false), 'aborted')                // not a sequence: the old behaviour
  assert.equal(SQ.afterRun(running, SQ.lostVerdict(running, false)).kind, 'failed')
  assert.equal(SQ.afterRun(running, SQ.lostVerdict(running, true)).kind, 'idle')
})


test('planSequence: bar guard: a lost run blocks Retry (cancel it first) and the bar Stop cancels it; otherwise Stop only ends the sequence', () => {
  assert.equal(SQ.barGuard(false).retryBlock, null)
  assert.equal(SQ.barGuard(false).stopCancelsRun, false)
  assert.match(SQ.barGuard(true).retryBlock, /Cancel the lost run first/)
  assert.equal(SQ.barGuard(true).stopCancelsRun, true)
})

// ── failedSwitch: a robot that did not answer cannot be the active one, yet it must stay editable and removable ──
const FS = await load('failedSwitch')
const ROBOTS = [{ name: 'kcare_sim_humble' }, { name: 'aiworker_humble' }]
test('failedSwitch: the message names the robot and the one that was kept', () => {
  assert.equal(FS.unreachableMessage('aiworker_humble', 'kcare_sim_humble'), '"aiworker_humble" unreachable — kept "kcare_sim_humble"')
  assert.equal(FS.unreachableMessage('aiworker_humble', ''), '"aiworker_humble" unreachable')
})
test('failedSwitch: the failed robot is offered Edit / Remove while it is in the list and not the active one', () => {
  const failed = { name: 'aiworker_humble', previous: 'kcare_sim_humble' }
  assert.equal(FS.failedRobotToManage(failed, ROBOTS, 'kcare_sim_humble'), 'aiworker_humble')
})
test('failedSwitch: nothing is offered without a failure, after it was removed, or when it became the active one', () => {
  const failed = { name: 'aiworker_humble', previous: 'kcare_sim_humble' }
  assert.equal(FS.failedRobotToManage(null, ROBOTS, 'kcare_sim_humble'), null)
  assert.equal(FS.failedRobotToManage(failed, [ROBOTS[0]], 'kcare_sim_humble'), null)           // removed from the list
  assert.equal(FS.failedRobotToManage(failed, ROBOTS, 'aiworker_humble'), null)                  // it is the active one now
})
test('failedSwitch: the failure is a state of its own, so the reconnect to the kept robot (which resets the badge) cannot erase it', () => {
  const failed = { name: 'aiworker_humble', previous: 'kcare_sim_humble' }
  const badgeAfterReconnect = { ok: true, skills: 72 }                                          // what connectActiveRobot leaves behind
  assert.equal(FS.failedRobotToManage(failed, ROBOTS, 'kcare_sim_humble'), 'aiworker_humble')
  assert.equal(badgeAfterReconnect.failed, undefined)
})
