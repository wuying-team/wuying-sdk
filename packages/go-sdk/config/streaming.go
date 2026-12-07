package config

// StreamingConfig enables internal business-message stream replay.
type StreamingConfig struct {
	Enabled bool
}

func (c *internalConfig) Streaming() StreamingConfig { return c.streaming }

// StreamingPolicy是可选配置能力，不扩展既有Config必选接口，兼容自定义配置实现。
func StreamingPolicy(c Config) StreamingConfig {
	if p, ok := c.(interface{ Streaming() StreamingConfig }); ok {
		return p.Streaming()
	}
	return StreamingConfig{}
}
