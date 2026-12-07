package agmessage

// IdentityRole selects SDK behavior; IM validates it against the token's user
// record. A role never grants authorization.
type IdentityRole string

const (
	RoleHuman   IdentityRole = "human"
	RoleMachine IdentityRole = "machine"
)

type MessageReceiveMode string

const (
	ReceiveFull        MessageReceiveMode = "full"
	ReceivePublishOnly MessageReceiveMode = "publish_only"
)

func (c Config) identityKind() string {
	if c.Role == RoleHuman {
		return "human"
	}
	if c.Role == RoleMachine {
		return "desktop"
	}
	return ""
}

func (c *Client) publishOnly() bool { return c.cfg.ReceiveMode == ReceivePublishOnly }

func (c *Client) requireReception() error {
	if c.publishOnly() {
		return newError(CodeInvalidArgument, "group message reception is disabled in publish-only mode")
	}
	return nil
}
