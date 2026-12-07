package runtimecommand

import (
	"strings"
	"testing"
)

func TestResultBoundsAndForeignScope(t *testing.T) {
	for _, body := range []string{`{"Invocations":[{"InvokeId":"foreign","InvokeDesktops":[]}]}`, `{"Invocations":[{"InvokeId":"i","InvokeDesktops":[{"DesktopId":"foreign","InvocationStatus":"Success","ExitCode":0}]}]}`, `{"Invocations":[{"InvokeId":"i","InvokeDesktops":[{"DesktopId":"a","InvocationStatus":"Success"}]}]}`} {
		if _, _, err := rows([]byte(body), "i", []string{"a"}); err == nil {
			t.Fatal("foreign or incomplete result accepted")
		}
	}
	body := `{"Invocations":[{"InvokeId":"i","InvokeDesktops":[{"DesktopId":"a","InvocationStatus":"Failed","ExitCode":9223372036854775807,"Output":"` + strings.Repeat("x", 16385) + `","Dropped":2}]}]}`
	result, _, err := rows([]byte(body), "i", []string{"a"})
	if err != nil || result[0].ExitCode != "9223372036854775807" || !result[0].OutputTruncated || len(result[0].Output) != 16384 {
		t.Fatalf("incorrect bounded output: %v", err)
	}
}
