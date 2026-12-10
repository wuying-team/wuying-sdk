ARG BASE_IMAGE
FROM ${BASE_IMAGE}

ARG MINTLIFY_FRAMEWORK_VERSION=0.0.4475
COPY mintlify-framework /opt/wuying/toolchains/mintlify/${MINTLIFY_FRAMEWORK_VERSION}/mint

LABEL org.opencontainers.image.title="wuying-ci-docs" \
      org.opencontainers.image.description="Offline Mintlify framework profile for wuying-sdk" \
      org.opencontainers.image.source="ytz/wuying-sdk" \
      io.wuying.toolchain.mintlify-framework="0.0.4475"

RUN set -eux; \
    test ! -L "/opt/wuying/toolchains/mintlify/${MINTLIFY_FRAMEWORK_VERSION}/mint"; \
    test "$(cat "/opt/wuying/toolchains/mintlify/${MINTLIFY_FRAMEWORK_VERSION}/mint/mint-version.txt")" = "${MINTLIFY_FRAMEWORK_VERSION}"; \
    find "/opt/wuying/toolchains/mintlify/${MINTLIFY_FRAMEWORK_VERSION}/mint" -type l -exec false {} +

ENV WUYING_MINTLIFY_FRAMEWORK_DIR=/opt/wuying/toolchains/mintlify/0.0.4475/mint \
    WUYING_TOOLCHAIN_OFFLINE_REQUIRED=true
