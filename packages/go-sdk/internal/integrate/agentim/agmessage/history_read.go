package agmessage

import "context"

// ReadHistoryPage is an IM-only read. It never runs handlers or advances inbox/applied cursors.
type ReadHistoryPage struct {
	GroupID        string
	SnapshotMaxSeq uint64
	NextAfterSeq   uint64
	More           bool
	Records        []DurableMessage
}

func (c *Client) ReadHistoryPage(ctx context.Context, group string, after uint64, limit int) (ReadHistoryPage, error) {
	out := ReadHistoryPage{}
	if !IsVirtualGroupID(group) || limit < 1 || limit > 500 {
		return out, newError(CodeInvalidArgument, "invalid history query")
	}
	p, e := c.historyScan(ctx, group, after, limit)
	if e != nil {
		return out, e
	}
	out.GroupID = p.GroupID
	out.SnapshotMaxSeq = p.SnapshotMaxSeq
	out.NextAfterSeq = p.NextAfterSeq
	out.More = p.More
	out.Records = make([]DurableMessage, 0, len(p.Records))
	for _, r := range p.Records {
		out.Records = append(out.Records, DurableMessage{GroupID: group, Seq: r.Seq, MessageID: r.MessageID, ClientMessageID: r.ClientMessageID, SenderUserID: r.SenderUserID, Data: r.Data})
	}
	return out, nil
}
