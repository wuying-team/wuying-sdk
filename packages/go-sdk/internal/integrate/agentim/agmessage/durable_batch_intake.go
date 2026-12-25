package agmessage

import (
	"context"
	"time"
)

// 固定一个入队协程，只在这里等待MaxDelay，封批不二次等待。
// 显式批量提交（explicit=true 或多条切片）跳过 MaxDelay 且独立原子落盘，不被其他请求插队。
func (b *durableBatchSender) runIntake() {
	var stash *batchEnqueueJob
	for {
		var first batchEnqueueJob
		if stash != nil {
			first = *stash
			stash = nil
		} else {
			select {
			case <-b.ctx.Done():
				return
			case first = <-b.intake:
			}
		}
		if first.explicit || len(first.envs) > 1 {
			ctx, cancel := context.WithTimeout(b.ctx, 5*time.Second)
			result := b.persistEnvelopes(ctx, first.envs, true)
			cancel()
			first.reply <- result
			if result.err == nil {
				b.notify()
			}
			continue
		}
		jobs := []batchEnqueueJob{first}
		if b.cfg.MaxDelay > 0 && b.publishers.Load() > 1 {
			timer := time.NewTimer(b.cfg.MaxDelay)
		collect:
			for len(jobs) < 32 {
				select {
				case job := <-b.intake:
					if job.explicit || len(job.envs) > 1 {
						j := job
						stash = &j
						break collect
					}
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
					if job.explicit || len(job.envs) > 1 {
						j := job
						stash = &j
						break collectReady
					}
					jobs = append(jobs, job)
				default:
					break collectReady
				}
			}
		}
		envelopes := make([]OutboundEnvelope, len(jobs))
		for i, job := range jobs {
			envelopes[i] = job.envs[0]
		}
		ctx, cancel := context.WithTimeout(b.ctx, 5*time.Second)
		queued := b.persistEnvelopes(ctx, envelopes, false)
		cancel()
		for i, job := range jobs {
			result := batchEnqueueResult{err: queued.err, reused: queued.reused}
			if queued.err == nil {
				result.envs = queued.envs[i : i+1]
			}
			job.reply <- result
		}
		if queued.err == nil {
			b.notify()
		}
	}
}
