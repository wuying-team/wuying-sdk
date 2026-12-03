import { RelayError } from './errors';
import { MEMORY_DELIVERY_MODE, type HelloFrame, type WelcomeFrame } from './protocol';

/** 恢复凭据只存在私有字段中，JSON 序列化、业务错误与重试材料均不暴露它。 */
export class MemorySession {
  #session: { endpoint: string; expiresAt: number; token: string } | null = null;
  #attempt: 'none' | 'fresh' | 'resume' = 'none';
  #disabled = false;

  get endpoint(): string | null { return this.#session?.endpoint ?? null; }
  get expiresAt(): number | null { return this.#session?.expiresAt ?? null; }

  expire(now: number): string | null {
    if (!this.#session || this.#session.expiresAt > now) return null;
    return this.clear();
  }

  hello(enabled: boolean): Partial<HelloFrame> {
    this.#attempt = !enabled || this.#disabled ? 'none' : this.#session ? 'resume' : 'fresh';
    if (this.#attempt === 'none') return {};
    return { deliveryMode: MEMORY_DELIVERY_MODE, ...(this.#session ? { resumeToken: this.#session.token } : {}) };
  }

  welcome(frame: WelcomeFrame): string | null {
    if (frame.deliveryMode !== MEMORY_DELIVERY_MODE) {
      this.#disabled = true;
      return this.clear();
    }
    if (this.#attempt === 'none' || !frame.returnEndpointId || !frame.returnEndpointExpiresAt || !frame.resumeToken) {
      throw new RelayError({ code: 'PROTOCOL_ERROR', message: 'unexpected memory welcome' });
    }
    if (this.#attempt === 'resume' && this.#session?.endpoint !== frame.returnEndpointId) {
      throw new RelayError({ code: 'PROTOCOL_ERROR', message: 'resumed return endpoint changed' });
    }
    this.#session = { endpoint: frame.returnEndpointId, expiresAt: frame.returnEndpointExpiresAt, token: frame.resumeToken };
    return null;
  }

  /** 仅识别当前 hello 的明确模式拒绝；鉴权错误和普通网络失败不能触发降级。 */
  rejection(code: string, message: string): { lost: string | null } | null {
    if (this.#attempt === 'none') return null;
    const unsupported = code === 'PROTOCOL_ERROR'
      && /^(?:envelope-unknown-field|frame-field-unknown|unknown field)(?:\s*:\s*|\s+)(?:deliveryMode|resumeToken)(?:\s|$)/i.test(message);
    const rejected = code === 'FORBIDDEN' && message === 'relay delivery mode negotiation rejected';
    if (!unsupported && !rejected) return null;
    // 恢复失败只终结原关联，不重放业务；允许一次无凭据的新端点协商。
    const wasResume = this.#attempt === 'resume';
    const lost = this.clear();
    if (unsupported || !wasResume) this.#disabled = true;
    return { lost };
  }

  clear(): string | null {
    const lost = this.#session?.endpoint ?? null;
    this.#session = null;
    return lost;
  }
}
