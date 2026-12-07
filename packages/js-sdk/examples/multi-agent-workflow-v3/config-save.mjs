// A command acknowledgement and a matching replica snapshot are independent.
export class ConfigSave {
  pending;
  status = '';
  begin(field, value) { this.pending = { field, value, acknowledged: false, matched: false }; this.status = '正在保存配置…'; }
  snapshot(config) {
    if (!this.pending) return false;
    this.pending.matched = config.desired[this.pending.field] === this.pending.value;
    return this.settle();
  }
  acknowledge() {
    if (!this.pending) return false;
    this.pending.acknowledged = true;
    this.status = '修改请求成功，等待配置同步确认；请勿重复提交。';
    return this.settle();
  }
  settle() {
    if (!this.pending?.matched || !this.pending.acknowledged) return false;
    this.pending = undefined; this.status = '配置已同步确认；实际执行效果需在后续运行中验证。'; return true;
  }
  expire() { if (this.pending) this.status = this.pending.acknowledged ? '请求成功，但同步尚未确认。可重新读取配置，请勿重复提交。' : '请求结果待确认。可重新读取配置，请勿重复提交。'; }
  fail(error, text) {
    if (error.outcome === 'unknown') { this.status = '请求结果待确认。可重新读取配置，请勿重复提交。'; }
    else { this.pending = undefined; this.status = text; }
  }
}
