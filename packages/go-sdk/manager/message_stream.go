package manager

import (
	"context"
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"io"
	"sync"
	"time"
)

type messageStream struct {
	manager       *ConversationManager
	ctx           context.Context
	cancel        context.CancelFunc
	acceptedReady chan struct{}
	resultReady   chan struct{}
	chunks        chan m.StreamChunk
	mu            sync.Mutex
	accepted      m.MessageAccepted
	acceptErr     error
	turn          m.Turn
	resultErr     error
}

func (a *ConversationManager) SendMessageStream(ctx context.Context, r m.SendRequest) m.MessageStream {
	if ctx == nil {
		ctx = context.Background()
	}
	life, cancel := context.WithTimeout(ctx, 10*time.Minute)
	s := &messageStream{manager: a, ctx: life, cancel: cancel, acceptedReady: make(chan struct{}), resultReady: make(chan struct{}), chunks: make(chan m.StreamChunk, 128)}
	go s.run(r)
	return s
}
func (s *messageStream) run(r m.SendRequest) {
	defer close(s.chunks)
	defer close(s.resultReady)
	defer s.cancel()
	accepted, e := s.manager.SendMessage(s.ctx, r)
	s.mu.Lock()
	s.accepted = accepted
	s.acceptErr = e
	s.mu.Unlock()
	close(s.acceptedReady)
	if e != nil {
		s.finish(m.Turn{}, e)
		return
	}
	messages := map[string]string{}
	turnVersion := ""
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for {
		changed := s.manager.service.Changed()
		v, e := conversationView(s.ctx, s.manager.service, r.RuntimeID, r.ConversationID)
		if e != nil {
			s.finish(m.Turn{}, e)
			return
		}
		for _, message := range v.Messages {
			if message.ConversationID != r.ConversationID || message.TurnID != accepted.TurnID {
				continue
			}
			raw, _ := json.Marshal(message)
			if messages[message.MessageID] == string(raw) {
				continue
			}
			messages[message.MessageID] = string(raw)
			if !s.emit(m.StreamChunk{Kind: "message", Message: &message}) {
				return
			}
		}
		for _, turn := range v.Turns {
			if turn.ConversationID != r.ConversationID || turn.TurnID != accepted.TurnID {
				continue
			}
			raw, _ := json.Marshal(turn)
			if turnVersion != string(raw) {
				turnVersion = string(raw)
				if !s.emit(m.StreamChunk{Kind: "turn", Turn: &turn}) {
					return
				}
			}
			switch turn.State {
			case "completed", "cancelled", "interrupted":
				s.finish(turn, nil)
				return
			case "failed":
				s.finish(turn, m.NewBusinessError("BUSINESS_REJECTED", "confirmed"))
				return
			}
		}
		select {
		case <-s.ctx.Done():
			s.finish(m.Turn{}, waitError(s.ctx.Err(), true))
			return
		case <-changed:
		case <-tick.C:
		}
	}
}
func waitError(e error, unknown bool) error {
	code := "CANCELLED"
	if e == context.DeadlineExceeded {
		code = "TIMEOUT"
	}
	outcome := "not_started"
	if unknown {
		outcome = "unknown"
	}
	return m.NewBusinessError(code, outcome)
}
func (s *messageStream) emit(chunk m.StreamChunk) bool {
	select {
	case s.chunks <- chunk:
		return true
	case <-s.ctx.Done():
		s.finish(m.Turn{}, waitError(s.ctx.Err(), true))
		return false
	default:
		s.finish(m.Turn{}, m.NewBusinessError("BUSINESS_REJECTED", "unknown"))
		return false
	}
}
func (s *messageStream) finish(t m.Turn, e error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.turn = t
	s.resultErr = e
}
func (s *messageStream) Accepted(ctx context.Context) (m.MessageAccepted, error) {
	if ctx == nil {
		return m.MessageAccepted{}, invalid()
	}
	select {
	case <-ctx.Done():
		return m.MessageAccepted{}, waitError(ctx.Err(), true)
	case <-s.acceptedReady:
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.accepted, s.acceptErr
	}
}
func (s *messageStream) Next(ctx context.Context) (m.StreamChunk, error) {
	if ctx == nil {
		return m.StreamChunk{}, invalid()
	}
	select {
	case <-ctx.Done():
		return m.StreamChunk{}, waitError(ctx.Err(), true)
	case v, ok := <-s.chunks:
		if ok {
			return v, nil
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.resultErr != nil {
			return m.StreamChunk{}, s.resultErr
		}
		return m.StreamChunk{}, io.EOF
	}
}
func (s *messageStream) Result(ctx context.Context) (m.Turn, error) {
	if ctx == nil {
		return m.Turn{}, invalid()
	}
	select {
	case <-ctx.Done():
		return m.Turn{}, waitError(ctx.Err(), true)
	case <-s.resultReady:
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.turn, s.resultErr
	}
}
func (s *messageStream) Cancel(ctx context.Context) (m.StateResult, error) {
	accepted, e := s.Accepted(ctx)
	if e != nil {
		return m.StateResult{}, e
	}
	return s.manager.CancelTurn(ctx, m.TurnRef{ConversationRef: accepted.ConversationRef, TurnID: accepted.TurnID})
}
func (s *messageStream) Close() { s.cancel() }
func (a *ConversationManager) SendMessageAndWait(ctx context.Context, r m.SendRequest) (m.MessageCompletion, error) {
	s := a.SendMessageStream(ctx, r)
	defer s.Close()
	accepted, e := s.Accepted(ctx)
	if e != nil {
		return m.MessageCompletion{}, e
	}
	for {
		_, e = s.Next(ctx)
		if e == io.EOF {
			break
		}
		if e != nil {
			return m.MessageCompletion{Accepted: accepted}, e
		}
	}
	turn, e := s.Result(ctx)
	return m.MessageCompletion{Accepted: accepted, Turn: turn}, e
}
