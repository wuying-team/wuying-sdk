package com.aliyun.wuying.sdk.manager;

import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static com.aliyun.wuying.sdk.internal.business.Values.error;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.business.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.util.*;
import java.util.concurrent.CompletionStage;

public final class WorkspaceManager extends BaseManager {
    public WorkspaceManager(BusinessService service) { super(service); }
        public CompletionStage<WorkspaceList> listWorkspaces(WorkspaceQuery request, CallContext ctx) { return listWorkspaces(request, null, ctx); }
    public CompletionStage<WorkspaceList> listWorkspaces(WorkspaceQuery request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final WorkspaceQuery frozenRequest=request==null?null:freeze(request); return readListWorkspaces(frozenRequest, ctx).thenApply(v -> { if(v.data.truncated)throw new BusinessException("UNSUPPORTED","not_started");WorkspaceList result=ListPagination.metadata(lists.page("listWorkspaces", frozenRequest, frozenOptions,v.data.entries),new WorkspaceList());result.projection=v.projection;result.current=v.data.current;result.parentWorkspaceId=v.data.parentWorkspaceId;return result; }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<WorkspacePage>> readListWorkspaces(WorkspaceQuery request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    NodeQueries.required(r.runtimeId);
                    ObjectNode p = Json.object();
                    if (r.parentWorkspaceId != null && !r.parentWorkspaceId.isEmpty())
                        p.put("parentRef", r.parentWorkspaceId);
                    return service.remote(c, r.runtimeId, "workspaces", p, WorkspacePage.class);
                });
    }

    public CompletionStage<Workspace> createWorkspace(
            CreateWorkspaceRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    NodeQueries.required(r.runtimeId);
                    NodeQueries.required(r.name);
                    return Json.convert(
                            NodeQueries.workspace(
                                    service.call(
                                            c,
                                            r.runtimeId,
                                            "gateway.createWorkspace",
                                            object("name", r.name))),
                            Workspace.class);
                });
    }

}
