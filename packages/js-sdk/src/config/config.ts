/**
 * 配置管理
 * 对应 Go 版本: config/config.go
 */
export interface UserConfig {
	/** 逐请求中继耗时诊断，默认开启；false 仅关闭该诊断。 */
	relayRequestDiagnostics?: boolean;
	/** 中继请求/响应的本地发送上限；默认 10 MiB，只可调小。persist=true 仍限 1 MiB。 */
	relayMaxDataBytes?: number;
    /** 默认预加载热点5群，首群完整应用后Ready；其余群按需同步。 */
    readinessMode?: 'legacy' | 'scoped';
    initialSync?: { readyGroupLimit?: number; waitForAllGroups?: boolean };
    /** 新群目录低频元数据对账周期，缺省30分钟，不控制消息补拉周期。 */
    directory?: { reconcileIntervalMs?: number };
    /** 启用 SDK 内部的业务消息流回放。 */
    streaming?: { enabled?: boolean };
    timeout?: number;
    maxRetries?: number;
    logger?: Logger;
    clientId?: string;
    /** Authentication POP endpoint; HTTPS outside loopback tests. */
    appStreamEndpoint?: string;
    /** Skill 管理 API 端点。默认: https://ecd.cn-shanghai.aliyuncs.com */
    skillMgmtEndpoint?: string;
    /** 售卖/积分 API 端点。默认: https://ecd.cn-shanghai.aliyuncs.com */
    salesEndpoint?: string;
    /** 阿里云 AccessKey ID，用于 AK/SK 签名的 API 调用。 */
    accessKeyID?: string;
    /** 阿里云 AccessKey Secret，用于 AK/SK 签名的 API 调用。 */
    accessKeySecret?: string;
}
export interface Logger {
    info(msg: string, ...args: unknown[]): void;
    warn(msg: string, ...args: unknown[]): void;
    error(msg: string, ...args: unknown[]): void;
    debug(msg: string, ...args: unknown[]): void;
}
export interface Config {
	relayMaxDataBytes(): number;
    timeout(): number;
    maxRetries(): number;
    retryBaseDelay(): number;
    retryMaxDelay(): number;
    logger(): Logger;
    clientId(): string;
    authCodeRefreshInterval(): number;
    loginTokenDefaultExpiry(): number;
    appStreamEndpoint(): string;
    // Skill Management / Sales / AK-SK
    skillMgmtEndpoint(): string;
    salesEndpoint(): string;
    accessKeyID(): string;
    accessKeySecret(): string;
}
const DEFAULT_TIMEOUT = 30000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_DELAY = 200;
const DEFAULT_RETRY_MAX_DELAY = 5000;
const DEFAULT_CLIENT_ID = 'sdk-client';
const DEFAULT_AUTH_CODE_REFRESH_INTERVAL = 30 * 60 * 1000;
const DEFAULT_LOGIN_TOKEN_DEFAULT_EXPIRY = 2 * 60 * 60 * 1000; // 2 hours
const DEFAULT_APP_STREAM_ENDPOINT = 'https://appstream-center.cn-shanghai.aliyuncs.com';
const DEFAULT_SKILL_MGMT_ENDPOINT = 'https://ecd.cn-shanghai.aliyuncs.com';
const DEFAULT_SALES_ENDPOINT = 'https://ecd.cn-shanghai.aliyuncs.com';
class DefaultLogger implements Logger {
    info(msg: string, ...args: unknown[]): void {
        console.log(`[INFO] ${msg}`, ...args);
    }
    warn(msg: string, ...args: unknown[]): void {
        console.warn(`[WARN] ${msg}`, ...args);
    }
    error(msg: string, ...args: unknown[]): void {
        console.error(`[ERROR] ${msg}`, ...args);
    }
    debug(msg: string, ...args: unknown[]): void {
        console.debug(`[DEBUG] ${msg}`, ...args);
    }
}
const defaultLogger = new DefaultLogger();
export class InternalConfig implements Config {
	private _relayMaxDataBytes: number;
    private _timeout: number;
    private _maxRetries: number;
    private _retryBaseDelay: number;
    private _retryMaxDelay: number;
    private _logger: Logger;
    private _clientId: string;
    private _authCodeRefreshInterval: number;
    private _loginTokenDefaultExpiry: number;
    private _appStreamEndpoint: string;
    // Skill Management / Sales / AK-SK
    private _skillMgmtEndpoint: string;
    private _salesEndpoint: string;
    private _accessKeyID: string;
    private _accessKeySecret: string;
    constructor(userConfig: UserConfig = {}) {
        this._relayMaxDataBytes = userConfig.relayMaxDataBytes ?? 10 * 1024 * 1024;
        for (const key of ['imDataDir', 'imPlatformId', 'businessDataMode']) {
            if (key in userConfig)
                throw new Error(`Retired SDK configuration: ${key}`);
        }
        this._timeout = userConfig.timeout ?? DEFAULT_TIMEOUT;
        this._maxRetries = userConfig.maxRetries ?? DEFAULT_MAX_RETRIES;
        this._retryBaseDelay = DEFAULT_RETRY_BASE_DELAY;
        this._retryMaxDelay = DEFAULT_RETRY_MAX_DELAY;
        this._logger = userConfig.logger ?? defaultLogger;
        this._clientId = userConfig.clientId ?? DEFAULT_CLIENT_ID;
        this._authCodeRefreshInterval = DEFAULT_AUTH_CODE_REFRESH_INTERVAL;
        this._loginTokenDefaultExpiry = DEFAULT_LOGIN_TOKEN_DEFAULT_EXPIRY;
        this._appStreamEndpoint = userConfig.appStreamEndpoint ?? DEFAULT_APP_STREAM_ENDPOINT;
        // Skill Management / Sales / AK-SK
        this._skillMgmtEndpoint = userConfig.skillMgmtEndpoint || DEFAULT_SKILL_MGMT_ENDPOINT;
        this._salesEndpoint = userConfig.salesEndpoint || DEFAULT_SALES_ENDPOINT;
        this._accessKeyID = userConfig.accessKeyID || '';
        this._accessKeySecret = userConfig.accessKeySecret || '';
    }
    timeout(): number { return this._timeout; }
    relayMaxDataBytes(): number { return this._relayMaxDataBytes; }
    maxRetries(): number { return this._maxRetries; }
    retryBaseDelay(): number { return this._retryBaseDelay; }
    retryMaxDelay(): number { return this._retryMaxDelay; }
    logger(): Logger { return this._logger; }
    clientId(): string { return this._clientId; }
    authCodeRefreshInterval(): number { return this._authCodeRefreshInterval; }
    loginTokenDefaultExpiry(): number { return this._loginTokenDefaultExpiry; }
    appStreamEndpoint(): string { return this._appStreamEndpoint; }
    // Skill Management / Sales / AK-SK
    skillMgmtEndpoint(): string { return this._skillMgmtEndpoint; }
    salesEndpoint(): string { return this._salesEndpoint; }
    accessKeyID(): string { return this._accessKeyID; }
    accessKeySecret(): string { return this._accessKeySecret; }
    validate(): void {
        if (!Number.isSafeInteger(this._relayMaxDataBytes) || this._relayMaxDataBytes < 1 || this._relayMaxDataBytes > 10 * 1024 * 1024)
            throw new Error('relayMaxDataBytes must be within [1,10485760]');
        if (this._timeout <= 0) {
            throw new Error('Timeout must be positive');
        }
        if (this._maxRetries < 0) {
            throw new Error('MaxRetries must be non-negative');
        }
    }
}
export function mergeToInternal(userConfig: UserConfig): Config {
    const config = new InternalConfig(userConfig);
    config.validate();
    return config;
}
