# FOTA approval request outcomes

`RuntimeManager.approveFotaUpdate(request, context)` keeps its existing request
fields and `CompletionStage<Void>` result. It sends the original
`ApproveFotaUpdate` POP action and `2020-10-02` version once. The existing cloud
write policy does not retry this action, even when `maxRetries` is greater than
one or an exception is marked retryable. The existing HTTP client does not
follow redirects or retry a failed connection. An unknown result is never
permission to invoke the write again.

Local parameter validation and a context or Client already cancelled/closed
before invocation remain `not_started`. Once the original transport attempt is
entered, HTTP 5xx, 408/429, redirects, transport errors, invalid JSON, malformed
or incomplete acknowledgements, cancellation and Client closure cannot prove
that the upgrade request had no effect: they are `unknown`. A structured HTTP
4xx response can confirm a rejection only when its exact Code is
`InvalidParameter`, `MissingParameter`, `Forbidden`, `Unauthorized`, or
`NOT_LOGIN`, it supplies a safe original RequestId, and an optional Success
field is boolean false. Conflicting/malformed Success values and unknown
business codes do not confirm rejection. `confirmed` describes that particular
remote refusal; it does not describe the desktop's upgrade or installation
state.

A successful response must be a JSON object with a nonempty safe original
RequestId. Optional Success and Code fields must have their expected boolean
and string types and indicate success. RequestIds retain Unicode and their
original value within a 512-byte UTF-8 metadata budget; controls, credential
echoes, URL-like values and larger values are withheld and cannot establish a
trusted acknowledgement or rejection. Code metadata uses the existing bounded
scalar filter. Exception text is still only the stable SDK code/outcome; no
response Message/body, credential or URL is added to default logs. A RequestId
acknowledges the original request only. `Void` success does not prove installation
completion, a ready desktop, or a new application/DCD version.

The existing BusinessService future, cancellation, timeout and Client lifecycle
owner remains authoritative. It may complete with unknown after the API worker
has started even when the caller has not observed an HTTP request. No separate
FOTA registry, task, timer, durable receipt, retry or recovery owner is added.
Ordinary reads, other POP writes and the two knowledge-download Action policies
are unchanged. Existing cloud request/response/failure metadata is sufficient;
this fix adds no repeated logs, response bodies or per-poll telemetry.

Local validation uses actual public RuntimeManager calls with synthetic imported
credentials and trusted localhost TLS. It checks exact original parameters,
single request counts, explicit rejection/unknown classifications, dropped
responses, redirects, deadlines, cancellation, closure and metadata privacy;
existing authentication/read and knowledge-download regressions remain selected.
These checks do not perform a real desktop upgrade. A real FOTA acceptance
scenario still requires its own fresh owned resource, actual offered version,
authorized upgrade owner and independently verified post-install ready/version
transition. An absent offer remains a baseline block, not a positive test.
