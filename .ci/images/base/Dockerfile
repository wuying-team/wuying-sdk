ARG BASE_IMAGE
FROM ${BASE_IMAGE}

LABEL org.opencontainers.image.title="wuying-ci-base" \
      org.opencontainers.image.description="Minimal trusted base for wuying-sdk CI profiles" \
      org.opencontainers.image.source="ytz/wuying-sdk"

RUN set -eux; \
    command -v bash; \
    command -v git; \
    command -v tar; \
    command -v sha256sum
