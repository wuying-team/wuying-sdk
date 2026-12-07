# Unified Gateway tool activity fixture

`gateway-tool-activity.json` contains two metadata-only frames serialized by the
Gateway's actual catalog/eventHandler implementation: a tool start and a status
snapshot. The identities and status are controlled test data. The fixture has no
prompt, command, tool input, output or credentials and proves no real execution.

The producer is the frozen Gateway catalog 21 build with artifact SHA-256
`fd88583d9ce05aa81f88fc1753ae3e8af241a5b87378470dbd772526108a4469`, source
snapshot-set SHA-256
`a7765885955a36c1f3e4988992e447043520d3c4d0f9362d2554431d4b986623`.
Its source HEAD was `00b8e5c0b3b0cd843bd927ffc555a46bbfe8a9db` plus the manifest's
recorded dirty snapshot; HEAD alone is not the source identity. Generation used
the existing `mindAgentProtocolConfig` literal from `internal/store/seed_catalogs.go`
and `newEventHandler(...).TryNormalize`, including the actual JSON serializer and
stable activity identity mapping. No Gateway production source was changed.

The resulting wire contract is Provider neutral:

```text
frame_type: ACTIVITY_SNAPSHOT
body.activityType: agent-gateway.tool-activity.v1
body.content: {toolCallId, tool_call_id, name, tool_name, status?}
```

This type is declared by Gateway `internal/contract/event.go` and its public
AG-UI payload documentation (SDK interface design §6.1.2; architecture 05's
generic tool activity row). It is not a new MindAgent-specific SDK branch.
Node and Go retain their previously accepted exact `agent-gateway.tool.v1`
snapshot alias; Java retains its existing `CUSTOM` envelope for that alias.
Unknown activity types remain excluded even if they contain tool-shaped fields.
The existing visibility, root/source/Run, sequence, deduplication and resource
budget guards remain in their original projection owners.

All three language tests consume these same bytes. A snapshot without explicit
terminal status must not imply successful execution. Repeated durable/stream
facts must not duplicate the tool or advance a live watermark. This fixture and
the local tests establish source compatibility, not a live cloud pass. In the
2026-11-22 failed live observation, SLS proved the original tool started and
completed within the test's wait, but the report did not retain the actual
activity type delivered to the SDK; that historical boundary remains unverified.

## ExecutionActivity state snapshots

`gateway-tool-activity-running.json` is produced by the actual catalog22
GenericWS handler after moving the tool-start literal to `static_fields.status`.
The exact frozen21 fixture remains unchanged as a negative start-state case.
`execution-activity-tool-snapshots.json` contains shared Node/Go/Java cases,
including explicitly synthetic optional input/output fields. Formal
`agent-gateway.tool-activity.v1` is accepted only at the snapshot's top level;
existing exact `agent-gateway.tool.v1` aliases keep their documented legacy
locations. A tool-shaped unknown or nested formal type does not become a Tool.

ExecutionActivity requires explicit known status for these snapshots. Missing,
unknown or pending status cannot create Running or expose an earlier Running
row as current proof. Known terminal states never reopen on later Running.
The exact source ToolCall identity, Run/root, user/private/redaction guards,
sequence/revision/frame counts and grouping continue to apply. Metadata-only
records can have a real name and empty text/result; names are never copied into
text and no body is invented. Consumers needing body availability must verify
it separately. Java tests load the shared bytes as Maven-derived classpath
resources, so invoking Maven from another working directory does not change
fixture resolution. None of these local tests is evidence of a cloud pass.
