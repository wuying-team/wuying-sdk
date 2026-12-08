# 各目标只调用现有包级命令；先安装相应依赖与工具链。
NODE_SDK := packages/js-sdk
GO_SDK := packages/go-sdk
JAVA_SDK := packages/java-sdk
CLI := packages/cli
JAVA_SDK_RUNTIME ?= 11

.PHONY: test-node test-go test-java test-cli test-android-host check-parity check-changes check-first-release check-node-distribution check-release llms check-docs check-ci

test-node:
	npm test --prefix $(NODE_SDK)

test-go:
	cd $(GO_SDK) && go test -race -count=1 -timeout=20m ./...

test-java:
	JAVA_SDK_RUNTIME=$(JAVA_SDK_RUNTIME) python3 $(JAVA_SDK)/scripts/ci-verify.py

test-cli:
	npm run build:sdk --prefix $(CLI)
	npm test --prefix $(CLI)

test-android-host:
	bash packages/android-sdk/scripts/test-jvm.sh

check-parity:
	node $(GO_SDK)/scripts/check-js-api-parity.mjs
	node $(GO_SDK)/scripts/js-cloud-manager-parity.mjs

check-changes:
	npm run change:check
	npm run change:test

# 首发批次的人工校验，不把固定版本约束加入后续每次 CI。
check-first-release:
	node scripts/release/first-release.mjs

check-node-distribution:
	python3 scripts/release/node_distribution_test.py

check-release:
	node --test scripts/release/release-plan.test.mjs
	python3 scripts/release/batch_release_test.py
	python3 scripts/release/release_request_test.py

llms:
	node scripts/build-llms-txt.mjs

check-docs:
	node --test scripts/docs.test.mjs
	node scripts/check-docs.mjs
	node scripts/build-llms-txt.mjs --check

check-ci: check-changes check-release
	node --test scripts/ci/check-github-actions.test.mjs
	node scripts/ci/check-github-actions.mjs
	bash -n scripts/ci/promote-github.sh
	python3 scripts/ci/promote_github_test.py
	bash -n scripts/ci/bootstrap-github-docs.sh
	python3 scripts/ci/bootstrap_github_test.py
	bash -n scripts/ci/import-github-pr.sh
	bash scripts/ci/import-github-pr.test.sh
	bash -n scripts/ci/package-artifacts.sh
	python3 scripts/ci/artifacts_test.py
	python3 scripts/release/node_distribution_test.py
