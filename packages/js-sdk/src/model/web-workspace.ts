import type { AgentRef, Block, Capability, Conversation, ConversationRef, Int64, Message, RuntimeRef } from './business';
/** Public display identities never replace execution references. */
export interface AgentPresentation {
    productId?: string;
    instanceLabel?: string;
    description?: string;
    iconUrl?: string;
    subAgentId?: string;
    source: 'instance' | 'profile';
}
export interface Expert extends AgentRef {
    expertId: string;
    name: string;
    description?: string;
    primaryAgentId: string;
    status: 'available' | 'missing' | 'ambiguous' | 'disabled' | 'unavailable';
    capabilities: {
        privateChat: Capability;
        groupMember: Capability;
    };
}
/** Completeness of one authoritative profile query, independent of Snapshot.projection.coverage.
 * A complete result can contain unavailable profiles. Re-read before execution. */
export interface ExpertDirectory extends RuntimeRef {
    primaryAgentId: string;
    experts: Expert[];
    complete: boolean;
}
export interface SidebarFilter {
    runtimeId?: string;
    titleQuery?: string;
    archive?: 'active' | 'archived' | 'all';
    pin?: 'all' | 'pinned' | 'unpinned';
    category?: 'standard';
}
export interface ConversationGroupQuery extends SidebarFilter {
    dimension: 'computer' | 'agent';
    groupSearch?: string;
    specialLabelMatches?: ('group' | 'unknown')[];
    limit?: number;
    cursor?: string;
}
export interface SidebarRowsQuery extends SidebarFilter {
    /** Omitted preserves activity ordering. Pinned order uses persisted owner metadata. */
    order?: 'activity' | 'pinned';
    group?: {
        dimension: 'computer' | 'agent';
        groupKey: string;
    };
    limit?: number;
    cursor?: string;
}
export interface SidebarGroup {
    groupKey: string;
    kind: 'computer' | 'agent' | 'group' | 'unknown';
    displayName?: string;
    count: number | null;
    countAccuracy: 'exact' | 'partial' | 'unknown';
    lastActivityAt: Int64;
    productId?: string;
    /** Directory serving Runtime; it is not the identity of the grouped computer. */
    runtimeId?: string;
    /** Display metadata only. Presence requires a unique mapping in the current authorized Runtime directory. */
    environmentId?: string;
    environmentType?: string;
}
export interface ConversationPresentation {
    productId?: string;
    environmentId?: string;
    environmentName?: string;
    kind: 'standard' | 'cron' | 'voice_call' | 'unknown';
    visibleInSidebar: boolean;
    pinOrder?: Int64;
    pinnedAt?: Int64;
}
export interface Coverage {
    state: 'complete' | 'partial' | 'unknown';
    reasonCode?: string;
}
export interface ExecutionTiming {
    startedAt?: Int64;
    finishedAt?: Int64;
    durationMs?: Int64;
}
export type ProcessPayload = {
    kind: 'reasoning';
    text?: string;
} | {
    kind: 'tool';
    name?: string;
    input?: unknown;
    output?: unknown;
    error?: unknown;
    truncated?: boolean;
} | {
    kind: 'progress_text';
    blocks: Block[];
} | {
    kind: 'interaction';
    interactionId?: string;
} | {
    kind: 'artifact' | 'file_change' | 'error';
    text?: string;
};
export interface PresentationItem {
    itemId: string;
    messageId: string;
    turnId: string;
    memberId?: string;
    toolCallId?: string;
    order: Int64;
    revision: Int64;
    state: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'unknown';
    kind: ProcessPayload['kind'];
    payload: ProcessPayload;
    timing?: ExecutionTiming;
}
export interface MessagePresentation {
    schemaVersion: '1';
    message: Message;
    snapshotRevision: string;
    answer: {
        state: 'final' | 'partial' | 'none' | 'unknown';
        itemIds: string[];
        blocks: Block[];
        coverage: Coverage;
    };
    process: {
        items: PresentationItem[];
        nextCursor: string | null;
        coverage: Coverage;
    };
    timing?: ExecutionTiming;
}
export interface PresentationQuery extends ConversationRef {
    messageId: string;
    cursor?: string;
    limit?: number;
    consistency?: 'cache' | 'refresh';
}
export interface ActiveExecution extends ConversationRef {
    executionId: string;
    ownerConversationId: string;
    turnId: string;
    memberId?: string;
    role: 'coordinator' | 'participant' | 'single' | 'unknown';
    state: 'active' | 'awaiting_interaction' | 'unknown';
    cancel: Capability;
    revision: Int64;
}
export interface ActiveExecutionSnapshot {
    executions: ActiveExecution[];
    complete: boolean;
}
export interface ComposerCapabilities extends ConversationRef {
    agentId?: string;
    memberId?: string;
    capabilities: {
        send: Capability;
        thinking: Capability;
        steer: Capability;
        skills: Capability;
        tools: Capability;
        knowledge: Capability;
        draftAttachments: Capability;
        voice: Capability;
        hostPlugins: Capability;
    };
    configOptions: {
        optionId: string;
        name: string;
        type: string;
        value?: string;
        options?: {
            value: string;
            label: string;
        }[];
    }[];
    attachments: {
        maxFileBytes: Int64;
        maxCount?: number;
        mimeTypes?: string[];
        coverage: Coverage;
    };
    revision: string;
}
export interface ModelCapabilities {
    groupName?: string;
    sortOrder?: number;
    description?: string;
    features?: Record<string, boolean>;
    thinking?: {
        supported: boolean;
        required?: boolean;
        defaultValue?: string;
        options: {
            value: string;
            label: string;
        }[];
    };
    inputModalities?: string[];
}
export interface CommandReceiptRef extends RuntimeRef {
    clientCommandId: string;
    conversationId?: string;
}
export interface CommandReceipt extends CommandReceiptRef {
    state: 'pending' | 'succeeded' | 'failed' | 'unknown';
    result?: unknown;
    errorCode?: import('./business').ErrorCode;
    retryable?: boolean;
    failureEffect?: 'none' | 'partial' | 'unknown';
    traceId?: string;
}
export type InputPart = {
    kind: 'text';
    text: string;
} | {
    kind: 'memberMention';
    memberId: string;
} | {
    kind: 'attachment';
    attachmentId: string;
};
export interface CreatedConversation extends ConversationRef {
    coordinatorMemberId?: string;
    memberMappings?: {
        clientMemberKey: string;
        memberId: string;
    }[];
    mappingState?: 'complete' | 'unknown';
}
export interface Workspace {
    workspaceId: string;
    name: string;
    displayPath: string;
    environmentId?: string;
}
export interface HostCapabilities extends RuntimeRef {
    workspaceQuery: Capability;
    workspaceCreate: Capability;
    workspaceSearch: Capability;
    voice: Capability;
    plugins: Capability;
    clipboard: Capability;
}
export interface WorkspacePage {
    current: Workspace;
    parentWorkspaceId?: string;
    entries: Workspace[];
    truncated: boolean;
}
/** The Gateway owns durable bytes. Applications persist this opaque draft handle. */
export interface DraftRef extends RuntimeRef {
    draftId: string;
}
export interface DraftAttachment extends DraftRef {
    attachmentId: string;
    name: string;
    mime: string;
    size: Int64;
    kind: string;
    createdAt: Int64;
}
export interface DraftSnapshot extends DraftRef {
    items: DraftAttachment[];
    remoteUpload: Capability;
}
export interface CommittedAttachment {
    attachmentId: string;
    name?: string;
    mime?: string;
    size?: Int64;
    kind: string;
}
export interface AttachmentPreview {
    attachmentId: string;
    kind: string;
    mime?: string;
    title?: string;
    text?: string;
    dataUrl?: string;
    unavailableReason?: string;
}
