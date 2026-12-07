package cloudapi

import (
	"bytes"
	"testing"
)

func TestAPIErrorTransportMetadataCannotBeOverriddenByRemoteBody(t *testing.T) {
	body := []byte(`{"Code":"InvalidParameter","Message":"synthetic diagnostic","RequestId":"local-original-request","StatusCode":400,"Action":"WrongAction","Version":"WrongVersion","Endpoint":"https://wrong.invalid","RawBody":"cHJpdmF0ZQ=="}`)
	e := parseAPIError("DeleteWyDriveFile", "2020-10-02", "https://configured.example/sales", body, 503)
	if e.StatusCode != 503 || e.Action != "DeleteWyDriveFile" || e.Version != "2020-10-02" || e.Endpoint != "https://configured.example/sales" || !bytes.Equal(e.RawBody, body) {
		t.Fatal("remote body overwrote original HTTP owner metadata")
	}
	if e.Code != "InvalidParameter" || e.RequestID != "local-original-request" || e.Message != "synthetic diagnostic" {
		t.Fatal("original public remote error fields lost")
	}
}
