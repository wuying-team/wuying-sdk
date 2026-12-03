package agmessage

import "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"

// The unified public surface re-exports only the relay data/configuration
// types callers need. The relay implementation and its Client remain internal;
// applications construct one agmessage.Client per authenticated identity.
type Credential = relay.Credential
type CredentialProvider = relay.CredentialProvider
type RelayConfig = relay.Config
type RelayOutboundSnapshot = relay.OutboundSnapshot
type RelayRequestDiagnostic = relay.RequestDiagnostic
type RelayPeerKind = relay.PeerKind
type RelayError = relay.RelayError
type RelayErrorCode = relay.ErrorCode
type RelayRequestOptions = relay.RequestOptions
type RelaySendOptions = relay.SendOptions
type RelayInboundRequest = relay.RelayRequest
type RelayRequestHandler = relay.RequestHandler
type RelayMessageHandler = relay.MessageHandler
type RelayMessage = relay.RelayMessage
type RelayTimeoutPolicy = relay.TimeoutPolicy
type RelayResponse = relay.Response
type RelayReceipt = relay.Receipt
type RelayRetryEnvelope = relay.RetryEnvelope
type RelayRetryResult = relay.RetryResult
type RelayCancelResult = relay.CancelResult
type RelayRequestState = relay.RequestState
type RelayHistoryQuery = relay.HistoryQuery
type RelayHistoryPage = relay.HistoryPage
type RelayDedupRecord = relay.DedupRecord
type RelayDedupStore = relay.DedupStore

const (
	RelayPeerHuman       RelayPeerKind      = relay.PeerKindHuman
	RelayPeerDesktop     RelayPeerKind      = relay.PeerKindDesktop
	RelayTimeoutContinue RelayTimeoutPolicy = relay.TimeoutPolicyContinue
	RelayTimeoutCancel   RelayTimeoutPolicy = relay.TimeoutPolicyCancel
)
