/**
 * J0 draft of the MC virtual-group administrator SDK, ported into the remote Java SDK module.
 *
 * <p>This package is protocol-independent: production HTTP/WebSocket paths, frame formats, admin
 * token encoding, authorization catalog schemas and system-identity registration are not frozen
 * and are supplied through {@link com.aliyun.wuying.sdk.internal.admin.AdminTransport}.
 *
 * <p>Scope is limited to administrator access for new-link virtual groups ({@code agv_}) and their
 * bound conversations ({@code agc_}). Short-lived streaming messages, ordinary IM member APIs,
 * ordinary IM groups, and {@code rlg_} relay groups are intentionally out of scope. This package is
 * a J0 port and is not production-ready.
 */
package com.aliyun.wuying.sdk.internal.admin;
