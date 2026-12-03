// Package wuying provides a unified SDK for Alibaba Cloud Wuying services.
//
// Usage:
//
//	client, err := wuying.NewClient(
//	    wuying.ClientOptions{AuthCode: "your-auth-code"},
//	    nil, // use default config, or pass *config.Config for customization
//	)
//	if err != nil {
//	    log.Fatal(err)
//	}
//	defer client.Close()
package wuying
