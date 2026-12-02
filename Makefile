# robotapp: dashboard (Next.js, frontend/). Run `make` targets from the repo root.
#
#   make run                 start the dev server on http://localhost:$(PORT) (foreground; Ctrl+C stops it).
#                            = ensure-env -> stop OUR previous run on the port (pid file) -> next dev -p $(PORT)
#   make run-frontend        alias of run
#   make install             create the node env (default conda env 'rapp', nodejs=20) + npm install; `make run`
#                            and the ci targets do the same by themselves when it is missing (AUTO_INSTALL=0 stops that)
#   make terminate           stop our dev server on $(PORT)
#   make status              is our dev server running (pid) and what HTTP code the page gives; reports a foreign
#                            process on $(PORT), never kills it
#   make logs                tail -n 40 -f of run/dev-$(PORT).log (make run tees the dev server output there)
#   make help                print this header
#   make ci                  test-make + lint + typecheck + unit + smoke    (build-frontend, deploy: below)
#
# Variables (command line or environment; same words as kcare_robot's `make install`):
#   PORT=3007                dev server port (a pid file .run.$(PORT).pid marks OUR process; a foreign one is
#                            reported, never killed)
#   RESTART=0                do not stop the previous run first (a busy port is then reported)
#   AUTO_INSTALL=0           do not create the env / npm install by themselves ('frontend/node_modules missing: run make install')
#   CONDA_ENV=name           conda env by name (default rapp; created when absent unless USE_EXISTING=1)
#   ENV_PREFIX=/path/env     conda env by path
#   USE_EXISTING=1           never create the env; fail with the list of envs when it is absent
#   USE_CURRENT=1            use the `node` already on PATH (nvm, system, activated env); never creates anything
#   NODE=/path/to/node       that exact node (implies USE_CURRENT=1)
#   FORCE=1                  allow conda base / the system node (refused otherwise)
# node must be >= 18.17 (Next 14). Details: scripts/ensure_env.sh, scripts/dev_server.sh, docs/commands.md.
SHELL := /bin/bash
ROOT  := $(shell pwd)
ROBOT_AGENT_DIR ?= $(ROOT)/../robot_agent
PYTHON          ?= python3
PORT            ?= 3007
RESTART         ?= 1
AUTO_INSTALL    ?= 1

# Cloudflare Pages project
CF_PROJECT      := robotapp
CF_ACCOUNT_ID   := 1efcf45616f03bd51d275417c690a3e5
CF_DOMAIN       := robot.aistations.org

ENSURE    := $(ROOT)/scripts/ensure_env.sh
DEV       := $(ROOT)/scripts/dev_server.sh
# put the chosen env's bin dir first on PATH for one command ("bin" prints "<dir>:" or nothing)
WITH_NODE := PATH="$$($(ENSURE) bin)$$PATH"

.PHONY: run run-frontend install-frontend install ensure-env terminate status logs help build-frontend deploy deploy-status \
        lint typecheck unit smoke ci gen-types check-deps test-make

ifeq ($(AUTO_INSTALL),0)
ensure-env: ; @true
else
ensure-env:
	@$(ENSURE) ensure
endif

run: ensure-env check-deps
ifneq ($(RESTART),0)
	@$(DEV) stop $(PORT)
endif
	cd $(ROOT)/frontend && $(WITH_NODE) $(DEV) start $(PORT) $(ROOT)/frontend/node_modules/.bin/next dev -p $(PORT)

run-frontend: run

install-frontend:
	cd $(ROOT)/frontend && $(WITH_NODE) npm install

install:
	@$(ENSURE) ensure

terminate:
	@$(DEV) stop $(PORT)

# read-only state of our server (pid file + HTTP code); needs no node env
status:
	@$(DEV) status $(PORT)

# follow the dev server output written by `make run`
logs:
	@$(DEV) logs $(PORT)

# print the header comment of this Makefile (the leading # lines, up to the first other line)
help:
	@awk '/^#/ { sub(/^# ?/, ""); print; next } { exit }' $(firstword $(MAKEFILE_LIST))

build-frontend: ensure-env
	cd $(ROOT)/frontend && $(WITH_NODE) npm run build

# ── CI: test-make + lint + typecheck + unit + smoke (no backend, no network, no dev server) ──
# Needs frontend/node_modules (ensure-env makes it; a symlink to another checkout's
# node_modules works too). test-make needs only bash.
FE_BIN := $(ROOT)/frontend/node_modules/.bin

check-deps: ensure-env
	@test -x $(FE_BIN)/tsc || { echo "frontend/node_modules missing: run 'make install' (or symlink one)"; exit 1; }

# Bash-only test of make run / ensure_env.sh / dev_server.sh with a fake conda, node and npm.
test-make:
	bash $(ROOT)/scripts/test_make_run.sh

# Repo rules (scripts/lint.mjs: endpoints in OpenAPI, HTTP only in lib/api.ts,
# no new bundled robot data, workaround tags inventoried) + ESLint when installed.
lint: check-deps
	$(WITH_NODE) node $(ROOT)/scripts/lint.mjs

typecheck: check-deps
	cd $(ROOT)/frontend && $(WITH_NODE) $(FE_BIN)/tsc --noEmit -p .

# Unit tests of the pure lib modules (planView replayed on recorded event files, chatMic): scripts/test_lib.mjs;
# the Fleet tab (fleetView, the fleet client with a fake fetch / WebSocket): scripts/test_fleet.mjs
unit: check-deps
	$(WITH_NODE) node --test --test-reporter=spec $(ROOT)/scripts/test_lib.mjs $(ROOT)/scripts/test_fleet.mjs $(ROOT)/scripts/test_sessions.mjs $(ROOT)/scripts/test_repeat.mjs

# Static export must build and produce the page (runs without a robot).
smoke: check-deps
	cd $(ROOT)/frontend && NEXT_TELEMETRY_DISABLED=1 $(WITH_NODE) $(FE_BIN)/next build
	@grep -q '<html' $(ROOT)/frontend/out/index.html && echo "smoke: out/index.html ok"

ci: test-make lint typecheck unit smoke

# Refresh frontend/lib/generated/openapi.json (+ openapi.d.ts when
# openapi-typescript is installed) from a robot_agent checkout.
#   make gen-types ROBOT_AGENT_DIR=../robot_agent PYTHON=python3
gen-types:
	ROBOT_AGENT_DIR=$(ROBOT_AGENT_DIR) PYTHON=$(PYTHON) $(ROOT)/scripts/gen_types.sh

# Deploy static export to Cloudflare Pages.
# Requires CLOUDFLARE_API_TOKEN in env (and optionally CLOUDFLARE_ACCOUNT_ID).
# Usage:
#   export CLOUDFLARE_API_TOKEN=<token>
#   make deploy
deploy:
	@if [ -z "$$CLOUDFLARE_API_TOKEN" ]; then \
		echo "ERROR: CLOUDFLARE_API_TOKEN not set."; \
		echo "  export CLOUDFLARE_API_TOKEN=<your_token>"; \
		echo "  Token needs: Account → Cloudflare Pages: Edit"; \
		exit 1; \
	fi
	@export CLOUDFLARE_ACCOUNT_ID=$${CLOUDFLARE_ACCOUNT_ID:-$(CF_ACCOUNT_ID)} && \
	 cd $(ROOT)/frontend && \
	 npm run build && \
	 npx wrangler pages deploy out --project-name=$(CF_PROJECT) --branch=main

# Show deploy status (custom domain + SSL).
deploy-status:
	@if [ -z "$$CLOUDFLARE_API_TOKEN" ]; then \
		echo "ERROR: CLOUDFLARE_API_TOKEN not set."; exit 1; \
	fi
	@curl -s "https://api.cloudflare.com/client/v4/accounts/$(CF_ACCOUNT_ID)/pages/projects/$(CF_PROJECT)/domains/$(CF_DOMAIN)" \
		-H "Authorization: Bearer $$CLOUDFLARE_API_TOKEN" \
		| python3 -c "import sys,json; r=json.load(sys.stdin).get('result',{}); print(f\"domain : {r.get('name')}\"); print(f\"status : {r.get('status')}\"); print(f\"ssl    : {r.get('validation_data',{}).get('status')} ({r.get('certificate_authority')})\")"
