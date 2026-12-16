.PHONY: help install build infra-up infra-down apps-up apps-down apps-rebuild-ui apps-rebuild-ingestion apps-rebuild-pipeline apps-rebuild-simulator bootstrap test integration smoke smoke-apps smoke-ingest-gate drill-ingest-gate drill-am-silence am-silence meta-silence-cmd obs-recreate wait-ready reset-demo typecheck check

help:
	@echo "MarketStream Make targets (run from marketstream/):"
	@echo "  make infra-up / apps-up / wait-ready / smoke / smoke-apps"
	@echo "  make drill-ingest-gate / drill-am-silence / meta-silence-cmd"
	@echo "  make apps-rebuild-ui|ingestion|simulator  (scoped; prefer over pipeline)"
	@echo "  make obs-recreate / reset-demo / check"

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

apps-rebuild-ui:
	pnpm apps:rebuild:ui

apps-rebuild-ingestion:
	pnpm apps:rebuild:ingestion

apps-rebuild-pipeline:
	pnpm apps:rebuild:pipeline

apps-rebuild-simulator:
	pnpm apps:rebuild:simulator

bootstrap:
	pnpm bootstrap

test:
	pnpm test

integration:
	RUN_INTEGRATION=1 pnpm test:integration

smoke:
	pnpm smoke

smoke-apps:
	pnpm smoke:apps

smoke-ingest-gate:
	pnpm smoke:ingest-gate

drill-ingest-gate:
	pnpm drill:ingest-gate

drill-am-silence:
	pnpm drill:am-silence

am-silence:
	pnpm am:silence $(ARGS)

meta-silence-cmd:
	pnpm meta:silence-cmd

obs-recreate:
	pnpm obs:recreate

wait-ready:
	pnpm wait:ready

reset-demo:
	pnpm reset:demo

typecheck:
	pnpm typecheck

check:
	pnpm check
