package com.aliyun.wuying.sdk.internal.admin;

/**
 * Supplies the current administrator token for one SDK operation or subscription handshake.
 *
 * <p>The provider is called afresh for each transport operation so a rotating token can be used.
 * It only supplies the credential; it does not expose or infer administrator permissions. Changing
 * to a different administrator identity requires a different cursor namespace in
 * {@link AdminImClient.Builder#cursorStore(String, GroupCursorStore)}.
 */
@FunctionalInterface
public interface AdminTokenProvider {

    AdminToken currentToken() throws Exception;
}
