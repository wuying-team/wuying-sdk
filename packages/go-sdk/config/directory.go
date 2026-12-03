package config

// DirectoryPolicy为可选配置能力，不扩展旧Config的必选方法，兼容外部自定义实现。
func DirectoryPolicy(c Config) DirectoryConfig {
	if v, ok := c.(interface{ Directory() DirectoryConfig }); ok {
		return v.Directory()
	}
	return DirectoryConfig{ReconcileIntervalMs: 1800000}
}
