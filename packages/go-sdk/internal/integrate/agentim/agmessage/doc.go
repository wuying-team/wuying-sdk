// Package agmessage implements the peer SDK for the AG virtual-group message
// link (虚拟群消息链路), protocol agmsg/v1. It is the Go counterpart of the
// Web ag-message entry and speaks the frozen wire contract in
// test/agmsg/protocol/CONTRACT.md.
//
// # The virtual-group message link
//
// A group message link is a dedicated WebSocket session to the MsgGateway:
//
//	GET <derived-url> (/agmsg/v1/ws)  ->  hello  ->  welcome  ->  publish/delivery ...
//
// The SDK derives the URL from Config.GatewayAddr and always appends the
// frozen path. The IM token travels only inside the hello auth object: it is
// never placed in a URL, a header, a business frame, a hash or an error
// message.
//
// # Identity
//
// The caller supplies an agmessage.CredentialProvider (the same token provider
// contract as the relay package) and a persistent MessageStateStore. The
// store must implement AtomicInstanceIDStore: the client refuses to connect
// when it does not, because generating a fresh clientInstanceId per process
// start would silently take over a different install identity. The optional
// Config.ClientInstanceID override must match the store and fails closed on a
// mismatch.
//
// # Two links, independent states
//
// The group message link and the (optional) control relay link report their
// states separately through LinkState/LinkState observers:
// connecting -> authenticated -> syncing -> ready, with degraded while
// reconnecting. The control relay link never gates the group message link:
// a missing or broken control relay leaves the group link ready.
//
// # Durable and transient
//
// durable publishes return when IM confirms acceptance; seq and persisted
// evidence arrive later. Confirmed self-publishes are merged into the local
// inbox without faking a remote handler delivery. transient publishes never
// occupy a durable seq, are never written
// to the durable inbox and have no offline recovery.
//
// The durable inbox keeps two cursors: receivedSeq is the highest contiguous
// durable seq committed to the local inbox, appliedSeq the highest contiguous
// seq whose handler succeeded. A handler failure blocks only that group's
// appliedSeq and is retried with bounded backoff; it never blocks other
// groups and there is no skip or force-advance. Gaps are repaired from
// history, and a periodic watermark reconciliation covers a lost last Push.
//
// # Publish outcomes
//
// GetPublishState distinguishes not_accepted / accepted / persisted /
// unknown. An unknown outcome is always returned as PERSISTENCE_UNKNOWN with
// the original clientMessageId and a PublishRetry handle; the SDK never
// reports a definite failure from a timeout and never silently changes a
// clientMessageId.
//
// # Management
//
// Management calls (create/get/list groups, add/remove/list members, update
// profile, close, audit) are sent as `call` frames. The SDK does not ask the
// caller for an additional proof: IM verifies the token and checks the
// operation-specific owner, controller binding, and membership rules.
// ListVirtualGroups never returns closing/closed groups to the end user.
//
// # Testing
//
// The package test suite runs fully offline against an httptest WebSocket
// peer that speaks agmsg/v1 through the same strict codec, and consumes the
// frozen vectors under testdata/agmsg. No native IM client SDK is imported.
package agmessage
