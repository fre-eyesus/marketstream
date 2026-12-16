.PHONY: install build infra-up infra-down apps-up apps-down bootstrap test integration smoke wait-ready typecheck check

install:
	pnpm install

build:
	pnpm build:packages

infra-up:
	pnpm infra:up

infra-down:
	pnpm infra:down

apps-up:
	pnpm apps:up

apps-down:
	pnpm apps:down

bootstrap:
	pnpm bootstrap

test:
	pnpm test

integration:
	RUN_INTEGRATION=1 pnpm test:integration

smoke:
	pnpm smoke

wait-ready:
	pnpm wait:ready

typecheck:
	pnpm typecheck

check:
	pnpm check
