package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
)

func nativeRead(ctx context.Context, s servicePort, r m.NativeContractRequest) (m.Snapshot[any], error) {
	return s.(*business.Service).NativeContractRead(ctx, r)
}
func nativeMutate(ctx context.Context, s servicePort, r m.NativeContractRequest, options []m.MutationOptions) (any, error) {
	opts, e := mutationOptions(options)
	if e != nil {
		return nil, e
	}
	return s.(*business.Service).NativeContractMutate(ctx, r, opts)
}
func (a *AgentManager) ReadNativeContract(ctx context.Context, r m.NativeContractRequest) (m.Snapshot[any], error) {
	if r.Kind != "agentRoutingConfig" && r.Kind != "catalogMetadata" {
		return m.Snapshot[any]{}, invalid()
	}
	return nativeRead(ctx, a.service, r)
}
func (a *ConversationManager) ReadNativeContract(ctx context.Context, r m.NativeContractRequest) (m.Snapshot[any], error) {
	if r.Kind != "conversationHistorySnapshot" && r.Kind != "pendingInteractionSnapshot" && r.Kind != "decisionEvents" {
		return m.Snapshot[any]{}, invalid()
	}
	return nativeRead(ctx, a.service, r)
}
func (a *ConversationManager) ObserveNativeContract(ctx context.Context, r m.NativeContractRequest, o m.Observer[any]) (m.Subscription, error) {
	if r.Kind != "decisionEvents" {
		return nil, invalid()
	}
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[any], error) { return a.ReadNativeContract(c, r) }, o)
}
func (a *ResourceManager) ReadNativeContract(ctx context.Context, r m.NativeContractRequest) (m.Snapshot[any], error) {
	if r.Kind != "nativeAttachmentPreview" && r.Kind != "workspaceFiles" && r.Kind != "remotePreview" {
		return m.Snapshot[any]{}, invalid()
	}
	return nativeRead(ctx, a.service, r)
}
func (a *ConversationManager) MutateNativeContract(ctx context.Context, r m.NativeContractRequest, options ...m.MutationOptions) (any, error) {
	return nativeMutate(ctx, a.service, r, options)
}
func (a *ResourceManager) MutateNativeContract(ctx context.Context, r m.NativeContractRequest, options ...m.MutationOptions) (any, error) {
	return nativeMutate(ctx, a.service, r, options)
}
