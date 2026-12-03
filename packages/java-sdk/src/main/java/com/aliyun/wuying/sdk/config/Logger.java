package com.aliyun.wuying.sdk.config;

/** Application logging sink. SDK diagnostics never supply credentials or remote bodies. */
public interface Logger {
    void info(String message, Object... values);
    void warn(String message, Object... values);
    void error(String message, Object... values);
    void debug(String message, Object... values);

    /** Quiet default for library use. Supply a sink to enable SDK diagnostics. */
    static Logger quiet() {
        return new Logger() {
            public void info(String message, Object... values) { }
            public void warn(String message, Object... values) { }
            public void error(String message, Object... values) { }
            public void debug(String message, Object... values) { }
        };
    }
}
