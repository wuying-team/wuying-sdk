package agmessage

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"nhooyr.io/websocket"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// ---------------------------------------------------------------------------
// fake peer
// ---------------------------------------------------------------------------

type fakePeer struct {
	t   *testing.T
	srv *httptest.Server

	mu        sync.Mutex
	conns     []*fakeConn
	frames    []recordedFrame
	hooks     map[string]func(*fakeConn, *frame) bool
	reqURLs   []string
	sessions  int
	publishNo int

	history            map[string][]historyRecord
	suppressHello      bool
	suppressPubRes     bool
	durableAccepted    bool
	suppressCall       bool
	suppressHist       bool
	suppressStreamMode bool // never echo streamMode in welcome
	callResults        map[string]json.RawMessage
	callErrors         map[string]string
	publishResults     map[string][]byte // clientMessageId -> last publish_result
}

type recordedFrame struct {
	conn *fakeConn
	f    *frame
	raw  []byte
}

type fakeConn struct {
	peer       *fakePeer
	ws         *websocket.Conn
	ctx        context.Context
	cancel     context.CancelFunc
	userID     string
	token      string
	instanceID string
	runForm    string
}

func newFakePeer(t *testing.T) *fakePeer {
	t.Helper()
	p := &fakePeer{
		t:              t,
		hooks:          make(map[string]func(*fakeConn, *frame) bool),
		history:        make(map[string][]historyRecord),
		callResults:    make(map[string]json.RawMessage),
		callErrors:     make(map[string]string),
		publishResults: make(map[string][]byte),
	}
	p.srv = httptest.NewServer(http.HandlerFunc(p.handle))
	t.Cleanup(p.srv.Close)
	return p
}

func (p *fakePeer) handle(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != WSPath {
		http.NotFound(w, r)
		return
	}
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{})
	if err != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	fc := &fakeConn{peer: p, ws: ws, ctx: ctx, cancel: cancel}
	p.mu.Lock()
	p.conns = append(p.conns, fc)
	p.reqURLs = append(p.reqURLs, r.URL.String())
	p.mu.Unlock()
	defer func() {
		cancel()
		_ = ws.Close(websocket.StatusNormalClosure, "done")
	}()
	for {
		_, data, err := ws.Read(ctx)
		if err != nil {
			return
		}
		f, perr := decodeFrame(data, DirectionOutbound)
		if perr != nil {
			p.mu.Lock()
			p.frames = append(p.frames, recordedFrame{conn: fc, raw: append([]byte(nil), data...)})
			p.mu.Unlock()
			p.t.Errorf("fake peer received an invalid client frame: %v", perr)
			continue
		}
		p.mu.Lock()
		p.frames = append(p.frames, recordedFrame{conn: fc, f: f, raw: append([]byte(nil), data...)})
		hook := p.hooks[f.Type]
		p.mu.Unlock()
		if hook != nil && hook(fc, f) {
			continue
		}
		p.defaultHandle(fc, f)
	}
}

func (p *fakePeer) onFrame(typ string, hook func(*fakeConn, *frame) bool) {
	p.mu.Lock()
	p.hooks[typ] = hook
	p.mu.Unlock()
}

func (fc *fakeConn) send(raw []byte) {
	if _, err := decodeFrame(raw, DirectionInbound); err != nil {
		fc.peer.t.Errorf("fake peer built an invalid server frame: %v", err)
	}
	if err := fc.ws.Write(fc.ctx, websocket.MessageText, raw); err != nil {
		return
	}
}

func (fc *fakeConn) closeNow() { _ = fc.ws.CloseNow() }

func (p *fakePeer) connCount() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.conns)
}

func (p *fakePeer) lastConn() *fakeConn {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.conns) == 0 {
		return nil
	}
	return p.conns[len(p.conns)-1]
}

func (p *fakePeer) framesOfType(typ string) []recordedFrame {
	p.mu.Lock()
	defer p.mu.Unlock()
	var out []recordedFrame
	for _, r := range p.frames {
		if r.f != nil && r.f.Type == typ {
			out = append(out, r)
		}
	}
	return out
}

func (p *fakePeer) frameCount(typ string) int { return len(p.framesOfType(typ)) }

func (p *fakePeer) requestURLs() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.reqURLs...)
}

func (p *fakePeer) setCallResult(operation string, result json.RawMessage) {
	p.mu.Lock()
	p.callResults[operation] = result
	delete(p.callErrors, operation)
	p.mu.Unlock()
}

// setCallError 让指定操作整调用失败，用于验证基础设施错误不会被伪装成空结果。
func (p *fakePeer) setCallError(operation, code string) {
	p.mu.Lock()
	p.callErrors[operation] = code
	p.mu.Unlock()
}

func (p *fakePeer) setHistory(groupID string, records []historyRecord) {
	sort.Slice(records, func(i, j int) bool { return records[i].Seq < records[j].Seq })
	p.mu.Lock()
	p.history[groupID] = records
	p.mu.Unlock()
}

func (p *fakePeer) defaultHandle(fc *fakeConn, f *frame) {
	switch f.Type {
	case frameHello:
		instanceID, _ := f.text("clientInstanceId")
		runForm, _ := f.text("runForm")
		auth := f.field("auth")
		token := ""
		if tk := authMember(auth, "token"); tk != nil {
			token = tk.str
		}
		userID := ""
		if decl := authMember(auth, "userId"); decl != nil {
			userID = decl.str
		} else {
			userID = strings.TrimPrefix(token, "token-for-")
		}
		p.mu.Lock()
		fc.userID = userID
		fc.token = token
		fc.instanceID = instanceID
		fc.runForm = runForm
		suppress := p.suppressHello
		streamSuppress := p.suppressStreamMode
		p.sessions++
		sessionID := "sess-" + strconv.Itoa(p.sessions)
		p.mu.Unlock()
		if !suppress {
			welcome := welcomeFrame(sessionID, userID)
			if mode, ok, _ := f.optText("groupSyncMode"); ok {
				var fields map[string]any
				_ = json.Unmarshal(welcome, &fields)
				fields["groupSyncMode"] = mode
				welcome, _ = json.Marshal(fields)
			}
			if mode, ok, _ := f.optText("streamMode"); ok && !streamSuppress {
				var fields map[string]any
				_ = json.Unmarshal(welcome, &fields)
				fields["streamMode"] = mode
				welcome, _ = json.Marshal(fields)
			}
			if kind, ok, _ := f.optText("identityKind"); ok {
				var fields map[string]any
				_ = json.Unmarshal(welcome, &fields)
				fields["identityKind"] = kind
				fields["receiveGroupMessages"], _ = f.boolean("receiveGroupMessages")
				welcome, _ = json.Marshal(fields)
			}
			fc.send(welcome)
		}
	case framePing:
		ts, _ := f.integer("tsMs")
		fc.send(pongFrame(ts))
	case framePublish:
		p.handlePublish(fc, f)
	case framePublishStateGet:
		p.handlePublishStateGet(fc, f)
	case frameHistoryGet:
		p.handleHistoryGet(fc, f)
	case frameCall:
		p.handleCall(fc, f)
	default:
		// ignore
	}
}

func (p *fakePeer) handlePublish(fc *fakeConn, f *frame) {
	frameID, _ := f.text("frameId")
	class, _ := f.text("deliveryClass")
	groupID, _, _ := f.optText("groupId")
	conversationID, _, _ := f.optText("conversationId")
	clientMessageID, _ := f.text("clientMessageId")
	echo := parseStreamMetaValue(f.field("stream"))
	p.mu.Lock()
	suppress := p.suppressPubRes
	durableAccepted := p.durableAccepted
	p.publishNo++
	serverMessageID := fmt.Sprintf("sm-%d", p.publishNo)
	seq := uint64(len(p.history[groupID]) + 1)
	p.mu.Unlock()
	var raw []byte
	if class == DeliveryClassDurable && !durableAccepted {
		raw = publishResultFrame(frameID, groupID, conversationID, clientMessageID, serverMessageID, class, &seq, true, "persisted")
	} else {
		raw = publishResultFrame(frameID, groupID, conversationID, clientMessageID, serverMessageID, class, nil, false, "accepted", echo)
	}
	p.mu.Lock()
	p.publishResults[clientMessageID] = raw
	p.mu.Unlock()
	if !suppress {
		fc.send(raw)
	}
}

func (p *fakePeer) handlePublishStateGet(fc *fakeConn, f *frame) {
	frameID, _ := f.text("frameId")
	clientMessageID, _ := f.text("clientMessageId")
	p.mu.Lock()
	saved := p.publishResults[clientMessageID]
	p.mu.Unlock()
	if saved == nil {
		fc.send(errorFrame(frameID, "NOT_FOUND", "no record of that clientMessageId", false, clientMessageID))
		return
	}
	var parsed map[string]any
	if err := json.Unmarshal(saved, &parsed); err != nil {
		fc.send(errorFrame(frameID, "INTERNAL", "stored result unreadable", true, clientMessageID))
		return
	}
	fc.send(buildPublishResultFromMap(frameID, parsed))
}

func buildPublishResultFromMap(frameID string, m map[string]any) []byte {
	b := newFrameBuilder(framePublishResult)
	b.str("frameId", frameID)
	if v, _ := m["groupId"].(string); v != "" {
		b.str("groupId", v)
	}
	if v, _ := m["conversationId"].(string); v != "" {
		b.str("conversationId", v)
	}
	b.str("clientMessageId", m["clientMessageId"].(string))
	b.str("serverMessageId", m["serverMessageId"].(string))
	b.str("deliveryClass", m["deliveryClass"].(string))
	if seq, ok := m["seq"].(string); ok {
		b.str("seq", seq)
	} else {
		b.null("seq")
	}
	b.boolean("persisted", m["persisted"].(bool))
	b.str("state", m["state"].(string))
	if stream, ok := m["stream"].(map[string]any); ok {
		b.rawField("stream", jsonData(stream))
	}
	raw, _ := b.finish()
	return raw
}

func (p *fakePeer) handleHistoryGet(fc *fakeConn, f *frame) {
	frameID, _ := f.text("frameId")
	groupID, _ := f.text("groupId")
	afterSeqStr, _ := f.text("afterSeq")
	afterSeq, _ := strconv.ParseUint(afterSeqStr, 10, 64)
	maxRecords := HistoryPageDefaultLimit
	if v := f.field("maxRecords"); v != nil && v.isInt {
		maxRecords = int(v.intVal)
	}
	p.mu.Lock()
	suppress := p.suppressHist
	all := append([]historyRecord(nil), p.history[groupID]...)
	p.mu.Unlock()
	if suppress {
		return
	}
	var page []historyRecord
	var snapshot uint64
	for _, rec := range all {
		if rec.Seq > snapshot {
			snapshot = rec.Seq
		}
		if rec.Seq <= afterSeq || len(page) >= maxRecords {
			continue
		}
		page = append(page, rec)
	}
	nextAfter := afterSeq
	more := false
	if len(page) > 0 {
		nextAfter = page[len(page)-1].Seq
		for _, rec := range all {
			if rec.Seq > nextAfter {
				more = true
				break
			}
		}
	}
	fc.send(historyPageFrame(frameID, groupID, snapshot, nextAfter, more, page))
}

func (p *fakePeer) handleCall(fc *fakeConn, f *frame) {
	frameID, _ := f.text("frameId")
	operation, _ := f.text("operation")
	p.mu.Lock()
	suppress := p.suppressCall
	result := p.callResults[operation]
	callErr := p.callErrors[operation]
	if operation == OpGetVirtualGroup && result == nil {
		var request struct {
			GroupID string `json:"groupId"`
		}
		_ = json.Unmarshal(f.rawField("request"), &request)
		var source struct {
			Groups []map[string]any `json:"groups"`
		}
		_ = json.Unmarshal(p.callResults[OpListVirtualGroups], &source)
		for _, g := range source.Groups {
			if g["groupId"] == request.GroupID {
				result = jsonData(g)
				break
			}
		}
	}
	if operation == OpListVirtualGroupsV1 && result == nil {
		var request struct {
			Cursor               string `json:"cursor"`
			Limit                int    `json:"limit"`
			ControllerUserID     string `json:"controllerUserId"`
			ConversationID       string `json:"conversationId"`
			ControllerInstanceID string `json:"controllerClientInstanceId"`
		}
		_ = json.Unmarshal(f.rawField("request"), &request)
		var source struct {
			Groups []map[string]any `json:"groups"`
		}
		_ = json.Unmarshal(p.callResults[OpListVirtualGroups], &source)
		rows := make([]map[string]any, 0, len(source.Groups))
		for _, g := range source.Groups {
			if request.ConversationID != "" && g["conversationId"] != request.ConversationID {
				continue
			}
			if request.ControllerUserID != "" && g["controllerUserId"] != request.ControllerUserID {
				continue
			}
			rows = append(rows, g)
		}
		limit := request.Limit
		if limit <= 0 {
			limit = MemberListDefaultLimit
		}
		offset := 0
		if strings.HasPrefix(request.Cursor, "v1:") {
			offset, _ = strconv.Atoi(strings.TrimPrefix(request.Cursor, "v1:"))
		}
		if offset > len(rows) {
			offset = len(rows)
		}
		end := offset + limit
		if end > len(rows) {
			end = len(rows)
		}
		nextCursor := ""
		if end < len(rows) {
			nextCursor = fmt.Sprintf("v1:%d", end)
		}
		result = jsonData(map[string]any{"groups": rows[offset:end], "nextCursor": nextCursor, "more": nextCursor != ""})
	}
	if operation == OpGetVirtualGroupsV1 && result == nil {
		var request struct {
			GroupIDs []string `json:"groupIds"`
		}
		_ = json.Unmarshal(f.rawField("request"), &request)
		var source struct {
			Groups []map[string]any `json:"groups"`
		}
		_ = json.Unmarshal(p.callResults[OpListVirtualGroups], &source)
		groups, unavailable := []map[string]any{}, []map[string]any{}
		for _, id := range request.GroupIDs {
			found := false
			for _, g := range source.Groups {
				if g["groupId"] == id {
					groups = append(groups, g)
					found = true
					break
				}
			}
			if !found {
				unavailable = append(unavailable, map[string]any{"groupId": id, "code": string(CodeNotFound)})
			}
		}
		result = jsonData(map[string]any{"groups": groups, "unavailable": unavailable})
	}
	if operation == OpListGroupChangesV1 && result == nil {
		result = jsonData(map[string]any{"changes": []any{}, "nextCursor": "fake-tail", "more": false, "resetRequired": false, "serverTimeMs": time.Now().UnixMilli()})
	}
	if operation == OpListRecentVirtualGroups && result == nil {
		var source struct {
			Groups []map[string]any `json:"groups"`
		}
		_ = json.Unmarshal(p.callResults[OpListVirtualGroups], &source)
		for _, g := range source.Groups {
			id, _ := g["groupId"].(string)
			g["conversationIdIm"] = ConversationIDPrefix + strings.TrimPrefix(id, GroupIDPrefix)
			g["createdAtMs"] = int64(1)
			g["lastMessageAtMs"] = int64(0)
			g["activityAtMs"] = int64(1)
			if g["membershipGeneration"] == nil {
				g["membershipGeneration"] = uint64(1)
			}
			if g["memberRevision"] == nil {
				g["memberRevision"] = uint64(1)
			}
			if g["status"] == nil {
				g["status"] = GroupStatusReady
			}
		}
		if source.Groups == nil {
			source.Groups = []map[string]any{}
		}
		result = jsonData(map[string]any{"groups": source.Groups, "selectionComplete": true, "indexSource": "redis", "indexGeneration": "fake-v1", "indexUpdatedAtMs": 1})
	}
	p.mu.Unlock()
	if suppress {
		return
	}
	if callErr != "" {
		fc.send(errorFrame(frameID, callErr, "injected call failure", true, ""))
		return
	}
	if result == nil {
		result = json.RawMessage(`{}`)
	}
	fc.send(callResultFrame(frameID, operation, result))
}

// pushDelivery sends one delivery frame from the service to the client.
func (p *fakePeer) pushDelivery(fc *fakeConn, groupID, messageID, clientMessageID, sender, class string, seq *uint64, data json.RawMessage) {
	fc.send(deliveryFrame(groupID, messageID, clientMessageID, sender, class, seq, data))
}

// pushStreamDelivery sends one transient stream delivery frame (top-level seq
// stays null; the replay seq lives in the nested stream object).
func (p *fakePeer) pushStreamDelivery(fc *fakeConn, groupID, messageID, clientMessageID, sender string, data json.RawMessage, stream *StreamMeta) {
	fc.send(deliveryFrame(groupID, messageID, clientMessageID, sender, DeliveryClassTransient, nil, data, stream))
}

// ---------------------------------------------------------------------------
// server-side frame builders
// ---------------------------------------------------------------------------

func welcomeFrame(sessionID, userID string) []byte {
	b := newFrameBuilder(frameWelcome)
	b.integer("v", ProtocolVersion)
	b.str("sessionId", sessionID)
	b.str("userId", userID)
	b.integer("platformId", 5)
	b.str("clientType", "agent_gateway")
	b.integer("serverTimeMs", time.Now().UnixMilli())
	b.str("capability", CapabilityVirtualGroup)
	b.str("runForm", RunFormAgentGateway)
	raw, _ := b.finish()
	return raw
}

func pongFrame(ts int64) []byte {
	b := newFrameBuilder(framePong)
	b.integer("tsMs", ts)
	raw, _ := b.finish()
	return raw
}

func publishResultFrame(frameID, groupID, conversationID, clientMessageID, serverMessageID, class string, seq *uint64, persisted bool, state string, streams ...*StreamMeta) []byte {
	b := newFrameBuilder(framePublishResult)
	b.str("frameId", frameID)
	if groupID != "" {
		b.str("groupId", groupID)
	}
	if conversationID != "" {
		b.str("conversationId", conversationID)
	}
	b.str("clientMessageId", clientMessageID)
	b.str("serverMessageId", serverMessageID)
	b.str("deliveryClass", class)
	if seq == nil {
		b.null("seq")
	} else {
		b.str("seq", strconv.FormatUint(*seq, 10))
	}
	b.boolean("persisted", persisted)
	b.str("state", state)
	if len(streams) > 0 && streams[0] != nil {
		s := streams[0]
		b.buf.WriteString(`,"stream":{"id":`)
		b.writeRawJSONString(s.ID)
		b.buf.WriteString(`,"phase":`)
		b.writeRawJSONString(s.Phase)
		seqStr := s.SeqString
		if seqStr == "" {
			seqStr = strconv.FormatUint(s.Seq, 10)
		}
		b.buf.WriteString(`,"seq":`)
		b.writeRawJSONString(seqStr)
		b.buf.WriteString(`,"issuedAtMs":`)
		b.buf.WriteString(strconv.FormatInt(s.IssuedAtMs, 10))
		b.buf.WriteByte('}')
	}
	raw, _ := b.finish()
	return raw
}

func deliveryFrame(groupID, messageID, clientMessageID, sender, class string, seq *uint64, data json.RawMessage, streams ...*StreamMeta) []byte {
	b := newFrameBuilder(frameDelivery)
	b.str("groupId", groupID)
	b.str("messageId", messageID)
	b.str("clientMessageId", clientMessageID)
	b.str("senderUserId", sender)
	b.str("deliveryClass", class)
	if seq == nil {
		b.null("seq")
	} else {
		b.str("seq", strconv.FormatUint(*seq, 10))
	}
	if len(streams) > 0 && streams[0] != nil {
		s := streams[0]
		b.buf.WriteString(`,"stream":{"id":`)
		b.writeRawJSONString(s.ID)
		b.buf.WriteString(`,"phase":`)
		b.writeRawJSONString(s.Phase)
		seqStr := s.SeqString
		if seqStr == "" {
			seqStr = strconv.FormatUint(s.Seq, 10)
		}
		b.buf.WriteString(`,"seq":`)
		b.writeRawJSONString(seqStr)
		b.buf.WriteString(`,"issuedAtMs":`)
		b.buf.WriteString(strconv.FormatInt(s.IssuedAtMs, 10))
		b.buf.WriteByte('}')
	}
	b.rawField("data", data)
	raw, _ := b.finish()
	return raw
}

func historyPageFrame(frameID, groupID string, snapshotMax, nextAfter uint64, more bool, records []historyRecord) []byte {
	b := newFrameBuilder(frameHistoryPage)
	b.str("frameId", frameID)
	b.str("groupId", groupID)
	b.str("snapshotMaxSeq", strconv.FormatUint(snapshotMax, 10))
	b.str("nextAfterSeq", strconv.FormatUint(nextAfter, 10))
	b.boolean("more", more)
	b.buf.WriteString(`,"records":[`)
	for i, rec := range records {
		if i > 0 {
			b.buf.WriteByte(',')
		}
		b.buf.WriteString(`{"seq":`)
		b.writeRawJSONString(strconv.FormatUint(rec.Seq, 10))
		b.buf.WriteString(`,"messageId":`)
		b.writeRawJSONString(rec.MessageID)
		if rec.ClientMessageID != "" {
			b.buf.WriteString(`,"clientMessageId":`)
			b.writeRawJSONString(rec.ClientMessageID)
		}
		b.buf.WriteString(`,"senderUserId":`)
		b.writeRawJSONString(rec.SenderUserID)
		b.buf.WriteString(`,"data":`)
		b.buf.Write(rec.Data)
		b.buf.WriteString(`}`)
	}
	b.buf.WriteString(`]`)
	raw, _ := b.finish()
	return raw
}

func callResultFrame(frameID, operation string, result json.RawMessage) []byte {
	b := newFrameBuilder(frameCallResult)
	b.str("frameId", frameID)
	b.str("operation", operation)
	b.rawField("result", result)
	raw, _ := b.finish()
	return raw
}

func errorFrame(frameID, code, message string, retryable bool, clientMessageID string) []byte {
	b := newFrameBuilder(frameError)
	if frameID != "" {
		b.str("frameId", frameID)
	}
	b.str("code", code)
	b.str("message", message)
	b.boolean("retryable", retryable)
	if clientMessageID != "" {
		b.str("clientMessageId", clientMessageID)
	}
	raw, _ := b.finish()
	return raw
}

// ---------------------------------------------------------------------------
// in-memory MessageStateStore (test-only fake; the SDK ships no disk DB)
// ---------------------------------------------------------------------------

type memStore struct {
	mu            sync.Mutex
	instanceID    string
	instanceCalls int
	identityErr   error

	groups         map[string]GroupState
	inbox          map[string]map[uint64]DurableRecord
	received       map[string]uint64
	applied        map[string]uint64
	outbound       map[string]OutboundEnvelope
	streamsends    map[string]StreamSendState
	visible        []VisibleGroup
	appendErr      error
	baseline       []VisibleGroup
	baselineSet    bool
	directory      DirectoryState
	directorySet   bool
	directorySaves []DirectoryState
}

func newMemStore() *memStore {
	return &memStore{
		groups:      make(map[string]GroupState),
		inbox:       make(map[string]map[uint64]DurableRecord),
		received:    make(map[string]uint64),
		applied:     make(map[string]uint64),
		outbound:    make(map[string]OutboundEnvelope),
		streamsends: make(map[string]StreamSendState),
	}
}

func (m *memStore) GetOrCreateClientInstanceID(ctx context.Context) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.instanceCalls++
	if m.identityErr != nil {
		return "", m.identityErr
	}
	if m.instanceID == "" {
		m.instanceID = fmt.Sprintf("inst-%d", m.instanceCalls)
	}
	return m.instanceID, nil
}

func (m *memStore) LoadGroupState(ctx context.Context, groupID string) (GroupState, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.groups[groupID]
	return s, ok, nil
}

func (m *memStore) LoadDirectoryBaseline(context.Context) ([]VisibleGroup, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]VisibleGroup(nil), m.baseline...), m.baselineSet, nil
}

func (m *memStore) SaveDirectoryBaseline(_ context.Context, rows []VisibleGroup) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.baseline = append([]VisibleGroup(nil), rows...)
	m.baselineSet = true
	return nil
}

func (m *memStore) LoadDirectoryState(context.Context) (DirectoryState, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.directory, m.directorySet, nil
}

func (m *memStore) SaveDirectoryState(_ context.Context, state DirectoryState) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.directory = state
	m.directorySet = true
	m.directorySaves = append(m.directorySaves, state)
	return nil
}

func (m *memStore) SaveGroupState(ctx context.Context, state GroupState) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.groups[state.GroupID] = state
	return nil
}

func (m *memStore) CleanupGroup(ctx context.Context, groupID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.groups, groupID)
	delete(m.inbox, groupID)
	delete(m.received, groupID)
	delete(m.applied, groupID)
	for id, env := range m.outbound {
		if env.GroupID == groupID {
			delete(m.outbound, id)
		}
	}
	out := m.visible[:0]
	for _, g := range m.visible {
		if g.GroupID != groupID {
			out = append(out, g)
		}
	}
	m.visible = out
	return nil
}

func (m *memStore) AppendDurable(ctx context.Context, rec DurableRecord) (AppendResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.appendErr != nil {
		return AppendResult{}, m.appendErr
	}
	if m.inbox[rec.GroupID] == nil {
		m.inbox[rec.GroupID] = make(map[uint64]DurableRecord)
	}
	if existing, ok := m.inbox[rec.GroupID][rec.Seq]; ok {
		if existing.DataHash != rec.DataHash || existing.MessageID != rec.MessageID {
			return AppendResult{}, fmt.Errorf("seq %d was already stored with different content", rec.Seq)
		}
		return AppendResult{Duplicate: true, ReceivedSeq: m.received[rec.GroupID]}, nil
	}
	m.inbox[rec.GroupID][rec.Seq] = rec
	if m.received[rec.GroupID] == 0 && m.groups[rec.GroupID].JoinedAfterSeq > 0 {
		m.received[rec.GroupID] = m.groups[rec.GroupID].JoinedAfterSeq
	}
	for {
		if _, ok := m.inbox[rec.GroupID][m.received[rec.GroupID]+1]; !ok {
			break
		}
		m.received[rec.GroupID]++
	}
	return AppendResult{
		Gap:         rec.Seq > m.received[rec.GroupID],
		ReceivedSeq: m.received[rec.GroupID],
	}, nil
}

func (m *memStore) LoadDurable(ctx context.Context, groupID string, afterSeq uint64, limit int) ([]DurableRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	byID := m.inbox[groupID]
	// The apply loop reads one contiguous inbox record at a time. Avoid sorting
	// the entire remaining test inbox for every record; large race-test fixtures
	// otherwise turn this in-memory helper into quadratic work unrelated to the
	// production store contract. Gaps and multi-record reads still use the
	// ordered fallback below.
	if limit == 1 && afterSeq != ^uint64(0) {
		if rec, ok := byID[afterSeq+1]; ok {
			return []DurableRecord{rec}, nil
		}
	}
	seqs := make([]uint64, 0, len(byID))
	for seq := range byID {
		if seq > afterSeq {
			seqs = append(seqs, seq)
		}
	}
	sort.Slice(seqs, func(i, j int) bool { return seqs[i] < seqs[j] })
	var out []DurableRecord
	for _, seq := range seqs {
		if len(out) >= limit {
			break
		}
		out = append(out, byID[seq])
	}
	return out, nil
}

func TestMemStoreLoadDurableOrdering(t *testing.T) {
	ctx := context.Background()
	store := newMemStore()
	maxSeq := ^uint64(0)
	// Insert out of order and leave a gap so the contiguous fast path cannot
	// accidentally change ordering, pagination, duplicate, or overflow behavior.
	for _, seq := range []uint64{maxSeq, 3, 1, 5, 2, 0} {
		rec := DurableRecord{GroupID: "g", Seq: seq, MessageID: fmt.Sprint(seq)}
		if _, err := store.AppendDurable(ctx, rec); err != nil {
			t.Fatal(err)
		}
		duplicate, err := store.AppendDurable(ctx, rec)
		if err != nil || !duplicate.Duplicate {
			t.Fatalf("duplicate semantics changed: seq=%d result=%+v err=%v", seq, duplicate, err)
		}
	}
	for _, tc := range []struct {
		name  string
		group string
		after uint64
		limit int
		want  []uint64
	}{
		{"first", "g", 0, 1, []uint64{1}},
		{"contiguous", "g", 1, 1, []uint64{2}},
		{"gap", "g", 3, 1, []uint64{5}},
		{"multiple", "g", 1, 3, []uint64{2, 3, 5}},
		{"page", "g", 3, 3, []uint64{5, maxSeq}},
		{"last", "g", maxSeq - 1, 1, []uint64{maxSeq}},
		{"overflow", "g", maxSeq, 1, nil},
		{"zero_limit", "g", 0, 0, nil},
		{"negative_limit", "g", 0, -1, nil},
		{"missing_group", "absent", 0, 1, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rows, err := store.LoadDurable(ctx, tc.group, tc.after, tc.limit)
			if err != nil || len(rows) != len(tc.want) {
				t.Fatalf("unexpected rows: rows=%+v want=%v err=%v", rows, tc.want, err)
			}
			for i, seq := range tc.want {
				if rows[i].GroupID != tc.group || rows[i].Seq != seq || rows[i].MessageID != fmt.Sprint(seq) {
					t.Fatalf("record order or contents changed: rows=%+v want=%v", rows, tc.want)
				}
			}
		})
	}
}

func (m *memStore) LoadReceivedSeq(ctx context.Context, groupID string) (uint64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.received[groupID] == 0 && m.groups[groupID].JoinedAfterSeq > 0 {
		return m.groups[groupID].JoinedAfterSeq, nil
	}
	return m.received[groupID], nil
}

func (m *memStore) MarkApplied(ctx context.Context, groupID string, seq uint64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if seq > m.applied[groupID] {
		m.applied[groupID] = seq
	}
	return nil
}

func (m *memStore) LoadAppliedSeq(ctx context.Context, groupID string) (uint64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.applied[groupID] == 0 && m.groups[groupID].JoinedAfterSeq > 0 {
		return m.groups[groupID].JoinedAfterSeq, nil
	}
	return m.applied[groupID], nil
}

func (m *memStore) SaveOutbound(ctx context.Context, env OutboundEnvelope) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.outbound[env.ClientMessageID] = env
	return nil
}

func (m *memStore) LoadOutbound(ctx context.Context, clientMessageID string) (OutboundEnvelope, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	env, ok := m.outbound[clientMessageID]
	return env, ok, nil
}

func (m *memStore) SaveVisibleGroups(ctx context.Context, groups []VisibleGroup) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.visible = append([]VisibleGroup(nil), groups...)
	return nil
}

func (m *memStore) LoadVisibleGroups(ctx context.Context) ([]VisibleGroup, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]VisibleGroup(nil), m.visible...), nil
}

// test helpers

func (m *memStore) seedGroup(groupID, conversationID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.groups[groupID] = GroupState{
		GroupID:        groupID,
		ConversationID: conversationID,
		Status:         GroupStatusReady,
		Visible:        true,
	}
	m.visible = append(m.visible, VisibleGroup{GroupID: groupID, ConversationID: conversationID, Status: GroupStatusReady})
}

func (m *memStore) receivedSeq(groupID string) uint64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.received[groupID]
}

func (m *memStore) appliedSeq(groupID string) uint64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.applied[groupID]
}

func (m *memStore) inboxCount(groupID string) int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.inbox[groupID])
}

func (m *memStore) outboundFor(clientMessageID string) (OutboundEnvelope, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	env, ok := m.outbound[clientMessageID]
	return env, ok
}

// storeWithoutIdentity implements MessageStateStore but deliberately not the
// atomic identity capability. Embedding the interface promotes exactly the
// aggregate methods and omits AtomicInstanceIDStore.
type storeWithoutIdentity struct{ MessageStateStore }

// ---------------------------------------------------------------------------
// client test helpers
// ---------------------------------------------------------------------------

type staticProvider struct {
	cred  relay.Credential
	err   error
	calls int
	mu    sync.Mutex
}

func (p *staticProvider) GetCredential(ctx context.Context) (relay.Credential, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls++
	if p.err != nil {
		return relay.Credential{}, p.err
	}
	return p.cred, nil
}

func testConfig(peer *fakePeer, store MessageStateStore) Config {
	cfg := DefaultConfig()
	// 老协议/角色测试使用单发夹具，显式关闭；机器缺省合批由专门用例验证。
	cfg.DurableBatch = &DurableBatchConfig{Enabled: false}
	// 旧用例显式选择全量等待以保留原测试意图；新默认10群由专门用例覆盖，不改回旧默认。
	cfg.InitialSync = &InitialSyncConfig{WaitForAllGroups: true}
	cfg.GatewayAddr = peer.srv.URL
	cfg.RunForm = RunFormAgentGateway
	cfg.Store = store
	cfg.DisableControlRelay = true
	cfg.AllowInsecureLoopback = true
	cfg.AcceptTimeout = 2 * time.Second
	cfg.SyncTimeout = 2 * time.Second
	cfg.Heartbeat = time.Minute
	cfg.Lease = 2 * time.Minute
	cfg.ApplyRetryMin = 5 * time.Millisecond
	cfg.ApplyRetryMax = 20 * time.Millisecond
	cfg.ReconcileInterval = -1
	return cfg
}

func newTestClient(t *testing.T, peer *fakePeer, store MessageStateStore, cfg *Config) *Client {
	t.Helper()
	var c Config
	if cfg == nil {
		c = testConfig(peer, store)
	} else {
		c = *cfg
		if c.GatewayAddr == "" {
			c.GatewayAddr = peer.srv.URL
		}
	}
	c.Store = store
	provider := &staticProvider{cred: relay.Credential{Token: "token-for-user-1"}}
	client, err := New(c, provider)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client
}

func connectTestClient(t *testing.T, c *Client) {
	t.Helper()
	connectClientCtx(t, c)
}

func waitFor(t *testing.T, timeout time.Duration, cond func() bool) bool {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return true
		}
		time.Sleep(2 * time.Millisecond)
	}
	return cond()
}

func jsonData(v any) json.RawMessage {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return raw
}
