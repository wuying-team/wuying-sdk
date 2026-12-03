package agmessage

// 同一严格校验用于显式补拉和自动补拉，不接受跨群/跨流或跳行的历史页。
func validateStreamPage(p *StreamHistoryPage, group, sender, id string, after uint64) *AGMessageError {
	if p.GroupID != group || p.SenderUserID != sender || p.StreamID != id {
		return newError(CodeConflict, "stream history scope mismatch")
	}
	if len(p.Records) > StreamHistoryMaxRecords {
		return newError(CodeInvalidArgument, "stream history page exceeds record bound")
	}
	if (p.Status == StreamStatusClosed || p.Status == StreamStatusNotFound || p.Status == StreamStatusTruncated) && len(p.Records) > 0 {
		return newError(CodeInvalidArgument, "terminal stream page contains records")
	}
	next := after
	for _, r := range p.Records {
		if r.GroupID != group || r.SenderUserID != sender || r.StreamID != id || r.Seq != next+1 || r.Seq > p.MaxSeq {
			return newError(CodeConflict, "stream history record scope or order mismatch")
		}
		next = r.Seq
	}
	if p.More && len(p.Records) == 0 {
		return newError(CodeInvalidArgument, "stream history made no progress")
	}
	if len(p.Records) > 0 && p.NextAfterSeq != next {
		return newError(CodeInvalidArgument, "stream history cursor skipped a record")
	}
	return nil
}
