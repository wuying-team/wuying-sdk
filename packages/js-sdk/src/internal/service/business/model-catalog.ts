import type * as M from '../../../model/business';
import { BusinessError, canonical, record } from './common';
import { sha256Hex } from '../../integrate/agentim/message/canonical';
export function modelCatalog(value: unknown, revision?: string): M.AgentModelCatalog {
    const r = record(value);
    if (!Array.isArray(r.models))
        throw new BusinessError('PROTOCOL_ERROR', 'Invalid model catalog');
    revision ??= BigInt('0x' + sha256Hex(new TextEncoder().encode(canonical(r))).slice(0, 15)).toString();
    const models: M.Model[] = r.models.map((v: unknown) => {
        const m = record(v);
        if (typeof m.id !== 'string' || !m.id)
            throw new BusinessError('PROTOCOL_ERROR', 'Missing model identity');
        const thinking = m.thinkingConfig && typeof m.thinkingConfig === 'object' ? m.thinkingConfig as Record<string, unknown> : undefined;
        const options = Array.isArray(thinking?.options) ? thinking.options.filter((o: any) => typeof o?.value === 'string' && typeof o.label === 'string') as {
            value: string;
            label: string;
        }[] : [];
        const config = m.config && typeof m.config === 'object' ? m.config as Record<string, unknown> : {};
        return { modelId: m.id, name: typeof m.name === 'string' ? m.name : m.id, available: true, revision, ...(typeof m.default === 'boolean' ? { isDefault: m.default } : {}), ...(typeof m.provider === 'string' ? { providerName: m.provider } : {}), ...(typeof m.groupName === 'string' ? { groupName: m.groupName } : {}), ...(typeof m.sortOrder === 'number' ? { sortOrder: m.sortOrder } : {}), ...(typeof m.description === 'string' ? { description: m.description } : {}), ...(m.features && typeof m.features === 'object' ? { features: Object.fromEntries(Object.entries(m.features).filter(([, v]) => typeof v === 'boolean')) as Record<string, boolean> } : {}), ...(thinking ? { thinking: { supported: thinking.supported === true, options, ...(typeof thinking.required === 'boolean' ? { required: thinking.required } : {}), ...(typeof thinking.defaultValue === 'string' ? { defaultValue: thinking.defaultValue } : {}) } } : {}), ...(Array.isArray(config.input) && config.input.every(v => typeof v === 'string') ? { inputModalities: config.input as string[] } : {}) };
    });
    const defaults = models.filter(m => m.isDefault === true);
    return { models, ...(defaults.length === 1 ? { defaultModelId: defaults[0].modelId } : {}) };
}
