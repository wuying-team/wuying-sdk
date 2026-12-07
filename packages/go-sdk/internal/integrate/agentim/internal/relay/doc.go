// Package relay implements the peer SDK for the Agent IM "relay link"
// (中继链路), protocol relay/v1. It is the Go counterpart of the Node
// RelayClient and speaks the frozen wire contract copied into
// relay/testdata/protocol (schemas, golden vectors and manifest hashes).
//
// # The relay link
//
// A relay link is a direct WebSocket session to the IM relay service:
//
//	GET <url> (default path /relay/v1/ws)  ->  hello  ->  welcome  ->  request/delivery ...
//
// A client never talks to its peer directly. A sync request produces an
// admission ACK and (later) a business response; an async send completes on
// the ACK. Both peers are ordinary IM users with equal permissions: peerKind
// ("human"/"desktop") is pairing metadata, not an authorization claim.
//
// # Token provider contract
//
// The caller supplies a CredentialProvider; the SDK calls
// GetCredential(ctx) on every connection attempt (including reconnects) and
// places the returned token into the hello frame's auth object. IM verifies
// the token and derives userId/platformId from its claims. Optional legacy
// declarations are checked against those verified claims. The provider owns
// acquisition and refresh of the existing IM user token. The SDK
// never signs, refreshes or stores the token, never puts it in a URL, a
// business frame, a hash or a retry envelope, and never falls back to an
// anonymous or older credential: a provider failure fails the connection.
//
// # "Accepted" is not "executed"
//
// accepted (admission) and execution are separate facts. An ACK only proves
// that IM recorded the request; a transport write, a missing response_ack, a
// timeout or an offline peer never prove business success or failure. Errors
// therefore carry independent acceptance/execution fields, and unknown
// outcomes are retried only through Retry with the original envelope (which
// re-submits the same requestId/issuedAt/dedupEpoch and queries/recoveres the
// original state) - never by silently generating a new requestId.
//
// # Timeouts and cancellation
//
// Two independent clocks exist: AcceptTimeout bounds waiting for local
// admission evidence (ACK or response) and yields ACCEPT_TIMEOUT with
// acceptance=unknown; the sync request deadline is owned by the server from
// its first receipt of the request and only bounds the local wait
// (RESPONSE_TIMEOUT). Cancellation is an intent, not a fact: Cancel sends a
// cancel frame and returns the cancel_ack, and only cancel_ack=not_started
// (or a later cancel_result=cancelled observed by the peer) produces
// CANCELLED. The caller context only controls the individual call; it never
// closes the client connection.
//
// # History paging
//
// GetHistory follows the paging rule from the contract: a page with an empty
// records array and a non-null nextCursor means the server consumed its scan
// budget and the caller MUST continue, not conclude that history ended. Only
// nextCursor=null ends the scan. Receiving history never invokes a business
// handler.
//
// # Testing
//
// relay/testdata/protocol is a byte-for-byte copy of the frozen contract; it
// is never edited here. The package test suite runs fully offline (a local
// httptest WebSocket server) and consumes those vectors for strict decoding,
// canonical JSON and data boundaries.
package relay
