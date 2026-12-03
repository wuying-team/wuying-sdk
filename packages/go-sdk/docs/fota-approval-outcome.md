# FOTA approval dispatch and outcome

`RuntimeManager.ApproveFotaUpdate` preserves its request, optional asynchronous callback
and void result. It dispatches the approval once, independent of MaxRetries. The existing
anonymous HTTP client already forbids redirects. The device UUID (wire `clientUuid`)
is not an idempotency token and cannot justify replaying this write. Other cloud actions
retain their existing retry and response handling.

Before HTTP dispatch, an invalid request or cancelled context is `not_started`. After
dispatch, transport loss, timeout, redirect, 408/429/5xx, unknown service rejection,
invalid/oversized JSON and a missing or unsafe original RequestId have `unknown` outcome.
Only an explicit known rejection code with a safe original RequestId in a non-408/non-429
4xx response is `confirmed`. Those codes are InvalidParameter, MissingParameter, Forbidden,
Unauthorized and NOT_LOGIN. Error values expose fixed SDK codes and bounded RequestId
metadata, never response bodies, endpoints or imported credentials. The existing service
passes the typed BusinessError through the same sync/async owner without replaying it.

A successful void result acknowledges the approval request. It does not certify that an
upgrade completed. The caller still needs independent reads of the original desktop's
installed application version, power status and readiness before declaring its lifecycle
complete. An unknown approval remains unknown; this change adds no operation store,
automatic receipt resolver, cancel, deletion or new resource allocation.

Tests use the actual public Client and RuntimeManager with configured retries and controlled
HTTP servers. They assert original parameters, single dispatch, zero redirected requests,
pre-dispatch cancellation, asynchronous settlement, safe opaque Unicode RequestId handling,
known rejection and uncertain response branches. They are local SDK tests, not cloud upgrade
acceptance. Existing cloudapi/service and public root-package tests cover unchanged consumers.
