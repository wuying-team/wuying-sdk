package agmessage

import (
	"context"
	"strconv"
)

func (m *memStore) BeginStreamPacket(_ context.Context, group string, env OutboundEnvelope, send StreamSend, issued int64) (OutboundEnvelope, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	key := group + "\x00" + send.ID
	if old, ok := m.outbound[env.ClientMessageID]; ok {
		if outboundConflict(old, group, env.ConversationID, env.DeliveryClass, env.DataHash, env.Stream) != nil {
			return OutboundEnvelope{}, newError(CodeMessageConflict, "conflicting packet")
		}
		return old, nil
	}
	s, ok := m.streamsends[key]
	if !ok {
		if send.Phase != StreamPhaseStart {
			return OutboundEnvelope{}, newError(CodeConflict, "missing start")
		}
		s = StreamSendState{GroupID: group, StreamID: send.ID, NextSeq: 1, Unresolved: map[uint64]string{}}
	} else {
		if s.Closing || s.Ended || s.Broken || send.Phase == StreamPhaseStart {
			return OutboundEnvelope{}, newError(CodeConflict, "stream closed or repeated start")
		}
	}
	if send.Phase == StreamPhaseEnd && len(s.Unresolved) > 0 {
		return OutboundEnvelope{}, newError(CodeConflict, "prior packets unresolved")
	}
	if s.NextSeq > StreamSafetyMaxSeq {
		return OutboundEnvelope{}, newError(CodeConflict, "sequence overflow")
	}
	env.Stream = &StreamMeta{ID: send.ID, Phase: send.Phase, Seq: s.NextSeq, SeqString: strconv.FormatUint(s.NextSeq, 10), IssuedAtMs: issued}
	s.Unresolved[s.NextSeq] = env.ClientMessageID
	s.NextSeq++
	s.Closing = send.Phase == StreamPhaseEnd
	m.outbound[env.ClientMessageID] = env
	m.streamsends[key] = s
	return env, nil
}
func (m *memStore) SettleStreamPacket(_ context.Context, group, id string, seq uint64, outcome StreamPacketOutcome, env OutboundEnvelope) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	key := group + "\x00" + id
	s, ok := m.streamsends[key]
	if !ok {
		return newError(CodeConflict, "missing state")
	}
	delete(s.Unresolved, seq)
	if outcome == StreamPacketBroken {
		s.Broken = true
	} else if env.Stream.Phase == StreamPhaseEnd {
		s.Ended = true
	}
	m.streamsends[key] = s
	m.outbound[env.ClientMessageID] = env
	return nil
}

func (m *memStore) BeginStreamBatch(_ context.Context, group string, envs []OutboundEnvelope, sends []StreamSend, issued int64) ([]OutboundEnvelope, error) {
	if len(envs) == 0 || len(envs) != len(sends) {
		return nil, newError(CodeInvalidArgument, "stream batch mismatch")
	}
	streamID := sends[0].ID
	seen := make(map[string]struct{}, len(envs))
	hasEnd := false
	for i := range envs {
		if sends[i].ID != streamID {
			return nil, newError(CodeInvalidArgument, "stream id mismatch")
		}
		if _, dup := seen[envs[i].ClientMessageID]; dup {
			return nil, newError(CodeConflict, "duplicate clientMessageId")
		}
		seen[envs[i].ClientMessageID] = struct{}{}
		if hasEnd {
			return nil, newError(CodeConflict, "end must be last in batch")
		}
		if sends[i].Phase == StreamPhaseEnd {
			hasEnd = true
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	key := group + "\x00" + streamID
	s, ok := m.streamsends[key]
	if !ok {
		if sends[0].Phase != StreamPhaseStart {
			return nil, newError(CodeConflict, "missing start")
		}
		s = StreamSendState{GroupID: group, StreamID: streamID, NextSeq: 1, Unresolved: map[uint64]string{}}
	} else {
		if s.Closing || s.Ended || s.Broken {
			return nil, newError(CodeConflict, "stream closed")
		}
		if hasEnd && len(s.Unresolved) > 0 {
			return nil, newError(CodeConflict, "prior packets unresolved")
		}
	}
	out := make([]OutboundEnvelope, len(envs))
	for i := range envs {
		send := sends[i]
		if (send.Phase == StreamPhaseStart) != (s.NextSeq == 1) {
			return nil, newError(CodeConflict, "invalid phase order")
		}
		if s.NextSeq > StreamSafetyMaxSeq {
			return nil, newError(CodeConflict, "sequence overflow")
		}
		env := envs[i]
		env.Stream = &StreamMeta{ID: streamID, Phase: send.Phase, Seq: s.NextSeq, SeqString: strconv.FormatUint(s.NextSeq, 10), IssuedAtMs: issued}
		s.Unresolved[s.NextSeq] = env.ClientMessageID
		s.NextSeq++
		if send.Phase == StreamPhaseEnd {
			s.Closing = true
		}
		m.outbound[env.ClientMessageID] = env
		out[i] = env
	}
	m.streamsends[key] = s
	return out, nil
}

func (m *memStore) SettleStreamBatch(_ context.Context, group, id string, outcome StreamPacketOutcome, envs []OutboundEnvelope) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	key := group + "\x00" + id
	s, ok := m.streamsends[key]
	if !ok {
		return newError(CodeConflict, "missing state")
	}
	for _, env := range envs {
		delete(s.Unresolved, env.Stream.Seq)
		if outcome == StreamPacketBroken {
			s.Broken = true
		} else if env.Stream.Phase == StreamPhaseEnd {
			s.Ended = true
		}
		m.outbound[env.ClientMessageID] = env
	}
	m.streamsends[key] = s
	return nil
}
func (m *memStore) LoadStreamSendState(_ context.Context, group, id string) (StreamSendState, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.streamsends[group+"\x00"+id]
	copy := map[uint64]string{}
	for n, v := range s.Unresolved {
		copy[n] = v
	}
	s.Unresolved = copy
	return s, ok, nil
}
