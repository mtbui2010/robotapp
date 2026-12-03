---
hide:
  - toc
---

# Two ways to command from the dashboard

!!! abstract "In this page"
    Which box and which button to use when **you** pick each skill (step by step), and which to use when the **robot** works out the steps itself (autonomous). Checked in code at fb9501f, not run against a robot.

<figure style="overflow-x:auto"><svg class="fd" role="img" aria-label="Two ways to command the robot" width="731" height="224.39999999999998" viewBox="0 0 731 224.39999999999998"><defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="ah"/></marker></defs><text class="hd" x="10" y="20">ASK</text><text class="hd" x="158" y="20">DECIDE</text><text class="hd" x="322" y="20">ACT</text><text class="hd" x="473" y="20">OBSERVE</text><text class="hd" x="621" y="20">CORRECT</text><path class="edge" d="M114,68.0 C218.0,68.0 218.0,68.0 322,68.0" marker-end="url(#arr)"/><rect class="lbg" x="202.6" y="59.0" width="30.8" height="16" rx="3"/><text class="lab" x="218.0" y="71.0" text-anchor="middle">runs</text><path class="edge" d="M429,68.0 C451.0,68.0 451.0,68.0 473,68.0" marker-end="url(#arr)"/><rect class="lbg" x="435.6" y="59.0" width="30.8" height="16" rx="3"/><text class="lab" x="451.0" y="71.0" text-anchor="middle">then</text><path class="edge" d="M114,182.4 C136.0,182.4 136.0,182.4 158,182.4" marker-end="url(#arr)"/><rect class="lbg" x="120.6" y="173.4" width="30.8" height="16" rx="3"/><text class="lab" x="136.0" y="185.4" text-anchor="middle">goal</text><path class="edge" d="M278,182.4 C300.0,182.4 300.0,182.4 322,182.4" marker-end="url(#arr)"/><rect class="lbg" x="284.6" y="173.4" width="30.8" height="16" rx="3"/><text class="lab" x="300.0" y="185.4" text-anchor="middle">plan</text><path class="edge" d="M429,182.4 C451.0,182.4 451.0,182.4 473,182.4" marker-end="url(#arr)"/><rect class="lbg" x="435.6" y="173.4" width="30.8" height="16" rx="3"/><text class="lab" x="451.0" y="185.4" text-anchor="middle">then</text><path class="edge" d="M577,182.4 C599.0,182.4 599.0,182.4 621,182.4" marker-end="url(#arr)"/><rect class="lbg" x="583.6" y="173.4" width="30.8" height="16" rx="3"/><text class="lab" x="599.0" y="185.4" text-anchor="middle">miss</text><a class="blk" href="https://mtbui2010.github.io/robot_agent/start/body/#mode-step"><title>Step by step: details</title><rect class="nb " x="10" y="38.5" width="104" height="59" rx="6"/><text class="t" x="62.0" y="57.5" text-anchor="middle">Step by step</text><text class="s" x="62.0" y="72.5" text-anchor="middle">a person picks</text><text class="s" x="62.0" y="87.5" text-anchor="middle">one skill</text></a><a class="blk" href="https://mtbui2010.github.io/robot_agent/start/body/#mode-step"><title>Run it: details</title><rect class="nb " x="322" y="46.0" width="107" height="44" rx="6"/><text class="t" x="375.5" y="65.0" text-anchor="middle">Run it</text><text class="s" x="375.5" y="80.0" text-anchor="middle">that skill only</text></a><a class="blk" href="https://mtbui2010.github.io/robot_agent/start/body/#mode-step"><title>Person looks: details</title><rect class="nb " x="473" y="38.5" width="104" height="59" rx="6"/><text class="t" x="525.0" y="57.5" text-anchor="middle">Person looks</text><text class="s" x="525.0" y="72.5" text-anchor="middle">and picks the</text><text class="s" x="525.0" y="87.5" text-anchor="middle">next step</text></a><a class="blk" href="https://mtbui2010.github.io/robot_agent/start/body/#mode-auto"><title>Autonomous: details</title><rect class="nb " x="10" y="152.9" width="104" height="59" rx="6"/><text class="t" x="62.0" y="171.9" text-anchor="middle">Autonomous</text><text class="s" x="62.0" y="186.9" text-anchor="middle">a person says</text><text class="s" x="62.0" y="201.9" text-anchor="middle">the goal</text></a><a class="blk" href="https://mtbui2010.github.io/robot_agent/start/body/#mode-auto"><title>Reason: details</title><rect class="nb " x="158" y="152.9" width="120" height="59" rx="6"/><text class="t" x="218.0" y="171.9" text-anchor="middle">Reason</text><text class="s" x="218.0" y="186.9" text-anchor="middle">understand, plan,</text><text class="s" x="218.0" y="201.9" text-anchor="middle">check</text></a><a class="blk" href="https://mtbui2010.github.io/robot_agent/start/body/#mode-auto"><title>Act: details</title><rect class="nb " x="322" y="152.9" width="107" height="59" rx="6"/><text class="t" x="375.5" y="171.9" text-anchor="middle">Act</text><text class="s" x="375.5" y="186.9" text-anchor="middle">one step</text><text class="s" x="375.5" y="201.9" text-anchor="middle">at a time</text></a><a class="blk" href="https://mtbui2010.github.io/robot_agent/start/body/#mode-auto"><title>Observe: details</title><rect class="nb " x="473" y="152.9" width="104" height="59" rx="6"/><text class="t" x="525.0" y="171.9" text-anchor="middle">Observe</text><text class="s" x="525.0" y="186.9" text-anchor="middle">did the step</text><text class="s" x="525.0" y="201.9" text-anchor="middle">really happen?</text></a><a class="blk" href="https://mtbui2010.github.io/robot_agent/start/body/#mode-auto"><title>Correct: details</title><rect class="nb " x="621" y="152.9" width="100" height="59" rx="6"/><text class="t" x="671.0" y="171.9" text-anchor="middle">Correct</text><text class="s" x="671.0" y="186.9" text-anchor="middle">retry, ask</text><text class="s" x="671.0" y="201.9" text-anchor="middle">or replan</text></a></svg></figure>

The two modes are explained for the whole system on the hub page: [the two modes](https://mtbui2010.github.io/robot_agent/start/body/#modes). This page is only about where to click.

| | Step by step | Autonomous |
|---|---|---|
| Who picks the skills | you | a planner |
| Where | Agent panel (top of the main area) | `💬 Chat` card |
| What you type | one line, `skill::params` | a goal in words |
| What you press | `Run` | `Send` (or Enter) |
| Preview without motion | no | `plan only` |

Screenshot of both places: **to capture**. The pictures kept in the repo (`docs/src/assets/`) show an older screen.

## Step by step { #mode-step }

**You choose each skill. The robot runs that skill and nothing else.**

!!! warning "These buttons move the robot"
    There is no `plan only` here. Keep `■ Cancel` in reach ([Stop a run](stop.md)).

### The Agent panel: one line, then `Run`

1. [Connect to a robot](connect.md). To see its skill names, open the left column and look at the Skills panel.
2. In the Agent panel, click cell 1 or cell 2. The blue border marks the active cell.
3. Write **one** line, for example `wait::1`.
4. Press `Run`, or Ctrl+Enter inside the cell.
5. Read the result in the Plan progress list. Then write the next line.

`Run` sends the active cell as a "direct" run: no planner writes or repairs it ([`AgentPanel.tsx:219`](https://github.com/mtbui2010/robotapp/blob/fb9501f/frontend/components/AgentPanel.tsx#L219), [`page.tsx:266-270`](https://github.com/mtbui2010/robotapp/blob/fb9501f/frontend/app/page.tsx#L266-L270)). The backend then calls the skills as written ([`agent.py:485-488`](https://github.com/mtbui2010/robot_agent/blob/c38f6b3/robot_agent/api/agent.py#L485-L488), [`run_direct`](https://github.com/mtbui2010/robot_agent/blob/c38f6b3/robot_agent/core/unified_agent.py#L494)).

!!! note "Several lines are not step by step"
    A cell with several lines runs them one after another **without waiting for you**.

### A pause between plans: `---`

Put a line that is only `---` between the plans in one cell ([`planSequence.ts:6`](https://github.com/mtbui2010/robotapp/blob/fb9501f/frontend/lib/planSequence.ts#L6)). `Run` then reads `Run (N plans)`. Only the first plan runs. A bar in the plan column waits for you:

| the plan | the buttons on the bar |
|---|---|
| succeeded | `▶ Run plan N`, `■ Stop` |
| failed | `↻ Retry plan N`, `⏭ Skip`, `■ Stop` |

With one line per plan, this is step by step with the lines written in advance.

### Other buttons that run what you picked

| control | where | what it runs |
|---|---|---|
| Shortcut button | left column, under the control bar | its saved plan, as a direct run. A one-line plan is one skill per click ([`page.tsx:866-868`](https://github.com/mtbui2010/robotapp/blob/fb9501f/frontend/app/page.tsx#L866-L868)) |
| Map click, lift, rotate, saved place | Map tab | one fixed skill, through `runSkill` = `POST /skill/<name>` ([`api.ts:816`](https://github.com/mtbui2010/robotapp/blob/fb9501f/frontend/lib/api.ts#L816), [`skills.py:199-205`](https://github.com/mtbui2010/robot_agent/blob/c38f6b3/robot_agent/api/skills.py#L199-L205)) |
| `🔥` Warm up | Devices panel | the skill `warmup_servers`, through the same call |

`runSkill` serves only these fixed controls. The Skills panel lists and edits skills; it has **no** run button. To run a skill of your choice, use the Agent panel.

## Autonomous { #mode-auto }

**You say the goal. The robot reasons, acts, observes and corrects.**

1. Press `💬 Chat` in the control bar of the left column.
2. Pick the planner in the card header.
3. Leave `plan only` ticked to see the plan without a move. It is ticked the first time. Untick it to make the robot act: the box then reads `plan only — will move`.
4. Type the goal, for example `put the apple on the counter`, and press Enter or `Send`.
5. When the robot asks something, your next message is the answer. `■ Stop` ends the run.

The choices ([`ChatPanel.tsx:95-101`](https://github.com/mtbui2010/robotapp/blob/fb9501f/frontend/components/ChatPanel.tsx#L95-L101); how the backend reads them: [`planner_names.py:20-25`](https://github.com/mtbui2010/robot_agent/blob/c38f6b3/robot_agent/core/planning/planner_names.py#L20-L25)):

| choice | value sent | what the backend runs |
|---|---|---|
| `SAGE + assist` (default) | `sage` | the AssistLoop: it understands the task, asks when unclear and guards each step |
| `SAGE plain loop` | `grace` (the old name, still accepted) | the plain ClosedLoop with the SAGE planner |
| `Direct` | `direct` | the same ClosedLoop with an LLM-only planner |

!!! warning "`Direct` is not step by step"
    `Direct` changes only the planner. The run is still a closed loop that picks the steps itself. For step by step, use the Agent panel.

The backend also keeps an older open-loop path (plan once, then run the steps): it is taken when a request names no planner, does not ask for `plan only`, and `ROBOT_AGENT_CLOSED_LOOP` is not `1` ([`unified_agent.py:386-393`](https://github.com/mtbui2010/robot_agent/blob/c38f6b3/robot_agent/core/unified_agent.py#L386-L393)). The chat card always names a planner.

In the Fleet view the chat is docked and has no planner list and no `plan only` box. More about the card: [Run a task from the chat](chat-task.md).

## There is no "Structured mode" switch

The Guide dialog says "Switch to Structured mode" ([`GuidePanel.tsx:238`](https://github.com/mtbui2010/robotapp/blob/fb9501f/frontend/components/GuidePanel.tsx#L238)). The current screen has no such switch. What it means is the Agent panel, which is always there. The same dialog also names a `Connect` button that no longer exists ([Connect to a robot](connect.md)).
