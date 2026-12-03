# Where robotapp fits

robotapp is the browser dashboard of the robot stack. It sits in the PEOPLE block, next to `robot_fleet`. The block is for people who give tasks to robots; robotapp is where a person does it by hand.

!!! abstract "In this page"
    - The block robotapp belongs to, and what it does and does not do.
    - One diagram of the inside, with a line on who calls it and whom it calls.
    - What is special about the design, with file and line.
    - A reading order for this site.

## The blocks

The stack has five blocks: PEOPLE (`robotapp`, `robot_fleet`, `robot_teleop`), BRAIN (`robot_agent`, `embodiplan`, and the AI servers), ROBOT REPOS (`kcare_robot`, `aiworker_robot`, `symbolic_robot`), BODY (`robot_body`) and WORLD (the real robot over ROS 2, or a simulator). The simulator that was once the repo `kcare_sim` is now the `sim/` part of `kcare_robot`. The full picture is on the shared map: [The map](https://mtbui2010.github.io/robot_agent/start/map/).

**robotapp does this:** it shows a robot's cameras, map and plan in a web page, and it sends the robot a task, a plan or a stop.

**robotapp does not do this:** it does not plan, move a robot or hold robot data. The `robot_agent` backend does that, and the dashboard only asks it (rule 1 of the repo's `CLAUDE.md`: call only the two OpenAPIs, through one client file each).

## Inside robotapp

```mermaid
flowchart TB
  P["app/page.tsx: owns the run"] --> A["lib/api.ts: the one robot client"]
  P --> F["lib/fleet.ts: the one fleet client"]
  PN["panels: chat, plan, cameras, map, recorder"] --> P
  A -->|"HTTP and WS /ws/agent, /ws/events, /ws/camera, port 8001 by default"| BE["robot_agent backend"]
  F -->|"HTTP and WS /ws/fleet, port 8100 by default"| FM["robot_fleet manager"]
  L["scripts/lint.mjs: checks both clients"] -.-> A
  L -.-> F
```

The ports are only defaults. The robot URL is the one chosen in the tab, or `http://<page host>:8001` ([`api.ts:120-130`](https://github.com/mtbui2010/robotapp/blob/main/frontend/lib/api.ts#L120-L130)). The fleet URL falls back to `http://localhost:8100` ([`fleet.ts:15`](https://github.com/mtbui2010/robotapp/blob/main/frontend/lib/fleet.ts#L15)).

**Who calls it, whom it calls.** A person calls it from a browser; no other repo imports it (not checked beyond this repo). It calls the robot_agent backend through `WebSocket(.../ws/agent)` ([`api.ts:861`](https://github.com/mtbui2010/robotapp/blob/main/frontend/lib/api.ts#L861)) and the robot_fleet manager through `WebSocket(.../ws/fleet)` ([`fleet.ts:58`](https://github.com/mtbui2010/robotapp/blob/main/frontend/lib/fleet.ts#L58)).

## What is special about the design

1. **Only two files may talk to a backend.** `lib/api.ts` is the client of robot_agent and `lib/fleet.ts` the client of robot_fleet; the lint refuses a `fetch()` or `new WebSocket()` anywhere else ([`lint.mjs:27`](https://github.com/mtbui2010/robotapp/blob/main/scripts/lint.mjs#L27), [`lint.mjs:75`](https://github.com/mtbui2010/robotapp/blob/main/scripts/lint.mjs#L75)).
2. **Only static files.** The build is a static export, so there is no dashboard server to run ([`next.config.js:4`](https://github.com/mtbui2010/robotapp/blob/main/frontend/next.config.js#L4)). One copy serves any robot.
3. **No robot data in the page.** Two JSON files may be bundled and no more; each is listed with its reason in the coupling doc ([`lint.mjs:26`](https://github.com/mtbui2010/robotapp/blob/main/scripts/lint.mjs#L26)). Everything else comes from the backend.
4. **A backend bug is fixed in the backend.** A UI workaround must carry a `BACKEND-WORKAROUND(<id>)` tag, and the lint checks that the id is listed ([`lint.mjs:17-18`](https://github.com/mtbui2010/robotapp/blob/main/scripts/lint.mjs#L17-L18), example at [`PlanPanel.tsx:555`](https://github.com/mtbui2010/robotapp/blob/main/frontend/components/PlanPanel.tsx#L555)).
5. **Real robots ask before they move.** A map click asks first when `confirm_goal` is set ([`MapPanel.tsx:245`](https://github.com/mtbui2010/robotapp/blob/main/frontend/components/MapPanel.tsx#L245)).

Line numbers are at the time of writing (2026-12-02), read from the working tree, not run against a robot.

## What was run

| Check | Result |
|---|---|
| `node scripts/lint.mjs` | not run: `node` is not installed on this machine |
| A screenshot of the dashboard | to capture: needs `frontend/node_modules` and a backend |
| The diagram above | rendered by the site build and seen in a headless Chrome screenshot on 2026-12-02 (`google-chrome --headless=new --screenshot`); all 7 nodes show |

## Read in this order

1. [Where robotapp sits](../overview.md): the dashboard, the backend and the robot.
2. [Getting started](../getting-started.md): install and run the offline checks.
3. [Key ideas](../how-it-works/key-ideas.md): eight design ideas, with evidence.
4. [Code map](../how-it-works/code-map.md): which file does what.
5. [Backend coupling](../reference/backend-coupling.md): what the dashboard knows about the backend.
6. [Glossary](../reference/glossary.md): short words, one line each.

Back to the shared map: [The map](https://mtbui2010.github.io/robot_agent/start/map/).
