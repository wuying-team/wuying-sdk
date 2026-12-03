// Package skillparams owns native skill input validation shared by SDK boundaries.
package skillparams

import "regexp"

var subAgentProviderPattern = regexp.MustCompile(`^[a-zA-Z-]{1,64}$`)

func ValidSubAgentProvider(value string) bool { return subAgentProviderPattern.MatchString(value) }
