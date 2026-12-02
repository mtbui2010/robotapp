# robotapp commands

```bash
make run                # ensure-env, stop our previous run on :3007, next dev -p 3007 (foreground)
make run-frontend       # alias of run
make install            # create the node env (conda 'rapp', nodejs=20) + npm install in frontend/
make terminate          # stop our dev server (pid file), nothing else
make status             # running or not (pid file .run.<PORT>.pid) + HTTP code of the page; a foreign listener is only reported
make logs               # tail -n 40 -f run/dev-<PORT>.log (written by make run)
make help               # print the header comment of the Makefile
make ci                 # test-make + lint + typecheck + unit + smoke (static build); node_modules is made by ensure-env
make test-make          # bash-only test of run / ensure_env.sh / dev_server.sh (fake conda, node, npm)
make unit               # scripts/test_lib.mjs: planView on recorded events, chatMic; scripts/test_fleet.mjs: Fleet tab
make gen-types ROBOT_AGENT_DIR=../robot_agent PYTHON=python3   # refresh lib/generated/openapi.json
make build-frontend     # static export to frontend/out/
CLOUDFLARE_API_TOKEN=… make deploy
make deploy-status
```

## Node environment (`scripts/ensure_env.sh`)

`run`, `build-frontend` and the ci targets `lint typecheck unit smoke` start with `ensure-env`: make the env
exist, check `node >= 18.17` (Next 14), run `npm install` in `frontend/` when `node_modules` is missing or
`package-lock.json` is newer than `node_modules/.package-lock.json`. Fast when ready. A `node_modules` symlink
(another checkout's) is left alone. Same words as kcare_robot's `make install`:

| Variable | Meaning |
|---|---|
| (none) | conda env `rapp`, `nodejs=20` from conda-forge, no sudo; created when missing |
| `CONDA_ENV=name` / `ENV_PREFIX=/path` | another conda env, by name / by path (created when absent) |
| `USE_EXISTING=1` | never create; when absent, fail with the list of envs |
| `USE_CURRENT=1` | the `node` on PATH (nvm, system, activated env); never creates anything |
| `NODE=/path/to/node` | that exact node (implies `USE_CURRENT=1`) |
| `FORCE=1` | allow conda base or the system node (refused otherwise) |
| `AUTO_INSTALL=0` | skip ensure-env; then `frontend/node_modules missing: run make install` as before |

A node that is too old is reported with the fix; an existing env is never modified.

## Restart (`scripts/dev_server.sh`)

`make run` writes `.run.<PORT>.pid` (git-ignored) with the pid of the process that owns the port (`exec next dev`),
only when the port is free. The stop step kills only that pid and its direct children (SIGTERM, 3 s, SIGKILL).
A foreign process on the port is reported and the run stops with an error; it is never killed. `PORT=3010`
changes the port; `RESTART=0` skips the stop step (a busy port is then reported). `make terminate` is the same stop.
`make run` also tees the dev server output to `run/dev-<PORT>.log` (git-ignored, rewritten at each start; the pid stays the server's own).
`make status` (`dev_server.sh status`) is read-only: "running (pid N) ... HTTP 200", "not running", or the pid of a foreign listener (never killed); `make logs` follows that log.
`make run` starts `next dev -p $(PORT)` directly, so `"dev": "next dev --port 3001"` in `package.json` only matters for `npm run dev`.

Cloudflare Pages project: `robotapp`. Custom domain: `robot.aistations.org`.
Account ID is pinned in the [Makefile](../Makefile).
