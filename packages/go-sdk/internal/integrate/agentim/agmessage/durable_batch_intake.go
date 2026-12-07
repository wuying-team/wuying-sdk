package agmessage

import (
	"context"
	"time"
)

// 固定一个入队协程，只在这里等待MaxDelay，封批不二次等待。
func (b *durableBatchSender) runIntake() {
	for {
		var first batchEnqueueJob
		select {
		case <-b.ctx.Done():
			return
		case first = <-b.intake:
		}
		jobs := []batchEnqueueJob{first}
		if b.cfg.MaxDelay > 0 && b.publishers.Load() > 1 {
			timer := time.NewTimer(b.cfg.MaxDelay)
		collect:
			for len(jobs) < 32 {
				select {
				case job := <-b.intake:
					jobs = append(jobs, job)
				case <-timer.C:
					break collect
				case <-b.ctx.Done():
					timer.Stop()
					return
				}
			}
			timer.Stop()
		} else {
		collectReady:
			for len(jobs) < 32 {
				select {
				case job := <-b.intake:
					jobs = append(jobs, job)
				default:
					break collectReady
				}
			}
		}
		envelopes := make([]OutboundEnvelope, len(jobs))
		for i, job := range jobs {
			envelopes[i] = job.env
		}
		ctx, cancel := context.WithTimeout(b.ctx, 5*time.Second)
		results, err := b.enqueueMany(ctx, envelopes)
		cancel()
		for i, job := range jobs {
			result := batchEnqueueResult{err: err}
			if err == nil {
				result.env = results[i]
			}
			job.reply <- result
		}
		if err == nil {
			b.notify()
		}
	}
}
