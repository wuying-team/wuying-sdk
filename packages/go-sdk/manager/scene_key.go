package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/model"
)

// GenerateSceneKeyRequest requires the target resource region, independently of the login region.
type GenerateSceneKeyRequest struct {
	DesktopId string `json:"desktopId"`
	RegionID  string `json:"regionId"`
	Scene     string `json:"scene,omitempty"`
}

// GenerateSceneKey issues once; an unknown outcome must not be retried automatically.
func (m *RuntimeManager) GenerateSceneKey(ctx context.Context, req *GenerateSceneKeyRequest, opts ...CallOption) (*model.GenerateSceneKeyResponse, error) {
	if req == nil || !cloudapi.ValidateSceneKeyInput(req.DesktopId, req.RegionID, req.Scene) {
		return nil, invalid()
	}
	r := *req
	sc, err := m.container(ctx)
	if err != nil {
		return nil, err
	}
	o := &callOptions{}
	for _, opt := range opts {
		opt(o)
	}
	run := func() (*model.GenerateSceneKeyResponse, error) {
		return sc.DesktopService().GenerateSceneKey(ctx, r.RegionID, r.DesktopId, r.Scene)
	}
	if o.asyncCallback != nil {
		safeGo(o.asyncCallback, func() { value, err := run(); o.asyncCallback(value, err) })
		return nil, nil
	}
	return run()
}
