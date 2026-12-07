package agmessage

import (
	"context"
	"errors"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/backoff"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// bootstrapControl只负责中继首次绑定和启动，不管理已建立连接的重连。
// 首次取安装身份的临时存储故障可在同一协程内恢复，不能靠重建共享生命周期重试。
func (c *Client) bootstrapControl(ctx context.Context) {
	var id string
	for attempt := 1; ; attempt++ {
		if ctx.Err() != nil {
			return
		}
		var idErr *AGMessageError
		id, idErr = c.ensureInstanceID(ctx)
		if idErr == nil {
			break
		}
		if ctx.Err() != nil {
			return
		}
		c.setControlState(LinkDegraded)
		c.reportError(idErr)
		if idErr.Code == CodeUnauthorized {
			// 身份不一致必须失败，不能重绑为另一账号或生成新的安装ID。
			return
		}
		policy := backoff.Policy{MaxAttempts: 1 << 30, BaseDelay: reconnectInitialBackoff, MaxDelay: reconnectMaxBackoff}
		// 这里只重试本地存储，采用有界指数退避，不与消息协程共享Rand。
		// 网络重连继续使用relay原有的抖动退避。
		if c.sleep(ctx, backoff.Delay(nil, policy, attempt)) != nil {
			return
		}
	}
	if ctx.Err() != nil {
		return
	}
	if c.cfg.ControlRelay.ClientInstanceID != "" && c.cfg.ControlRelay.ClientInstanceID != id {
		c.setControlState(LinkDegraded)
		c.reportError(newError(CodeUnauthorized, "relay client instance id does not match the persistent store"))
		return
	}
	// 绑定仅发生在首次启动；保持relay原有的连接后禁止改身份校验。
	if err := c.control.BindClientInstanceID(id); err != nil {
		if ctx.Err() == nil {
			c.setControlState(LinkDegraded)
			c.reportError(err)
		}
		return
	}
	if err := c.control.Connect(ctx); err != nil && ctx.Err() == nil {
		var re *relay.RelayError
		if errors.As(err, &re) && re.Code == relay.CodeClientClosed {
			return
		}
		// relay的supervisor已经启动，后续认证/网络重试由它负责，不能再次绑定。
		c.reportError(err)
	}
}
