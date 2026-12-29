# 各目标只调用现有包级命令；先安装相应依赖与工具链。
NODE_SDK := packages/js-sdk
GO_SDK := packages/go-sdk
JAVA_SDK := packages/java-sdk
CLI := packages/cli
JAVA_SDK_RUNTIME ?= 11

.PHONY: test-node test-go test-java test-cli test-android-host check-parity check-changes check-first-release check-node-distribution check-release check-toolchain check-cicd-v2 ci-change ci-doctor release-verify llms check-docs check-ci-public check-ci-internal check-ci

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
	python3 scripts/release/release_authorization_test.py
	python3 scripts/release/batch_release_test.py
	python3 scripts/release/release_v2_test.py

check-cicd-v2:
	python3 scripts/ci/cicd_v2_test.py

check-toolchain:
	python3 scripts/ci/toolchain.py check
	python3 scripts/ci/toolchain_test.py

# 固定 Git 范围：make ci-change CI_BASE=<sha> CI_HEAD=<sha>
# 或直接传路径：make ci-change PATHS="packages/js-sdk/src/a.ts docs/README.md"
ci-change:
	@if [ -n "$(CI_BASE)" ] || [ -n "$(CI_HEAD)" ]; then \
		test -n "$(CI_BASE)" && test -n "$(CI_HEAD)"; \
		python3 scripts/ci/cicd_v2.py impact --base "$(CI_BASE)" --head "$(CI_HEAD)"; \
	else \
		python3 scripts/ci/cicd_v2.py impact --paths $(PATHS); \
	fi

ci-doctor:
	@test -n "$(SELECTION)" && test -n "$(RESULTS)"
	python3 scripts/ci/cicd_v2.py doctor --selection "$(SELECTION)" --results "$(RESULTS)"

release-verify:
	@test -n "$(BATCH)"
	python3 scripts/release/release-v2.py verify --batch "$(BATCH)" --json

llms:
	node scripts/build-llms-txt.mjs

check-docs:
	node --test scripts/docs.test.mjs
	node scripts/check-docs.mjs
	node scripts/build-llms-txt.mjs --check

check-ci-public: check-changes check-release check-toolchain
	python3 scripts/ci/hosted_java_test.py
	python3 scripts/ci/public_copy.py
	python3 scripts/ci/public_copy_test.py
	python3 scripts/ci/select_ci_test.py
	python3 scripts/ci/public_projection_test.py
	bash -n scripts/ci/promote-github.sh
	python3 scripts/ci/promote_github_test.py
	python3 scripts/ci/promotion_recovery_test.py
	bash -n scripts/ci/bootstrap-github-docs.sh
	bash -n scripts/ci/import-github-pr.sh
	bash scripts/ci/import-github-pr.test.sh
	bash -n scripts/ci/package-artifacts.sh
	python3 scripts/release/node_distribution_test.py

check-ci-internal:
	node --test .aoneci/skills/wuying-sdk-release/rolling-cr.test.mjs .aoneci/scripts/archive-cr.test.mjs
	python3 -B .aoneci/scripts/read_completion_test.py
	python3 scripts/ci/internal_release_cr_contract_test.py
	python3 scripts/ci/cicd_v2_test.py
	node --test scripts/ci/check-github-actions.test.mjs
	node scripts/ci/check-github-actions.mjs
	python3 scripts/ci/bootstrap_github_test.py
	python3 scripts/ci/artifacts_test.py
	bash scripts/ci/check-public-snapshot.sh

check-ci: check-ci-public check-ci-internal
