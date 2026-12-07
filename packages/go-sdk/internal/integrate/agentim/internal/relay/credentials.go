package relay

import "context"

// Credential is the immutable IM identity snapshot handed to the SDK for one
// connection attempt. Token alone is sufficient: IM verifies it and derives
// the user and platform from its signed claims. UserID and PlatformID are
// optional legacy declarations; when supplied, IM checks them for a mismatch.
//
// The Token field is never logged, never placed in a URL, never written into
// business data, hashes or retry envelopes. It only ever appears in the
// hello.auth object of the first frame of a connection.
type Credential struct {
	// UserID is an optional legacy declaration, checked against the token.
	UserID string
	// PlatformID is an optional legacy declaration. A nonzero value is sent;
	// set HasPlatformID to declare platform zero explicitly.
	PlatformID    int
	HasPlatformID bool
	// Token is the existing IM user token.
	Token string
}

// CredentialProvider supplies one credential snapshot per connection
// attempt, including every reconnect. It is the caller's responsibility to
// refresh or cache the token. The SDK calls GetCredential with the client
// lifecycle context; returning an error fails that connection attempt
// (UNAUTHORIZED) and never falls back to an anonymous identity or an older
// credential.
type CredentialProvider interface {
	GetCredential(ctx context.Context) (Credential, error)
}
