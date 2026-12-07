# Knowledge download composite outcomes

`AgentManager.downloadKnowledgeFiles(request, context)` submits one
`AnonymousInitKnowledgeFileDownloadTasks` and one
`AnonymousStartKnowledgeFileDownloadTasks` per requested file. Each POP write is
sent at most once, regardless of `maxRetries` or `BusinessException.isRetryable()`.
The supplied UUID, or one UUID generated for the invocation, remains fixed; each
file uses the original UUID plus its zero-based index. A failure is not permission
to resubmit Init or Start, including by calling the composite again.

Before the first HTTP attempt, local validation and an already-cancelled context
remain `not_started`. After either knowledge action is dispatched, transport
failure, timeout, cancellation, server/redirect responses and malformed or
incomplete responses are `unknown`. A first Init structured HTTP 4xx response
(excluding 408/429) is a confirmed rejection only for the exact remote codes
`InvalidParameter`, `MissingParameter`, `Forbidden`, `Unauthorized`, or
`NOT_LOGIN`. Other remote codes do not prove absence of side effects. This narrow
policy does not change ordinary reads or other POP action policies.

After a valid Init response identifies exactly one original TaskId, the composite
retains it in the existing immutable `BusinessException.getTaskIds()` list. Any
subsequent failure is `unknown`, including a Start local precheck, confirmed
rejection, malformed result, cancellation or Client closure. Identities from
previous files are retained in their original order. Ambiguous/missing identities
are not invented. The existing BusinessService completion owner still determines
when cancellation, deadline or Client closure completes the public future: if it
fires before response parsing identifies a task, `taskIds` can be empty even when
the remote operation may have executed. The SDK does not delay closure to discover
future identities, and this method does not add a durable CommandReceipt or a
second operation registry. Retained IDs are the known subset, not a claim of a
complete remote task listing or proof that a task succeeded.

Received knowledge task bodies reach the composite parser before its next
lifecycle check, so the worker can preserve already decoded task identities. No
Start is dispatched after that check fails. This does not alter the original
public future's cancellation/closure ownership or promise late metadata.

Exception text contains stable SDK code/outcome only. Knowledge error metadata is
bounded to formatted scalar codes/RequestIds and excludes values echoing current
imported credential fields. Init TaskId credential echoes are rejected as unknown protocol responses before
they can enter recovery metadata. Otherwise TaskIds retain the existing opaque
nonempty-string contract, including Unicode and long IDs: no format, length or
namespace is inferred. The explicit taskIds getter preserves those original
private identities; exception text does not render them. Remote
Message/body, TaskResults.Url download URLs and imported credentials are not copied to
error text or default diagnostics. Successful download URL results remain private
application data under the existing public result contract.

Validation uses actual public WuyingClient/AgentManager with synthetic imported
credentials and trusted localhost TLS. It proves request count, original UUID,
known task retention, error classification and privacy, not cloud capability or
a usable knowledge-space fixture. No cloud knowledge task was created by these
tests. A real positive scenario still requires an authorized knowledge space and
a completed file; current account baseline gaps remain separate.
