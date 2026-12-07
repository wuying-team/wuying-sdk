package cloudapi

import (
	"errors"
	"github.com/aliyun/wuying-sdk-go/model"
	"testing"
)

func TestSkillMutationRawGroupValidation(t *testing.T) {
	for _, body := range []string{`{"OperationTasks":[{"TaskId":"opaque leading and trailing "},{"TaskId":"opaque leading and trailing "}]}`, `{"OperationTasks":[],"SkippedSkillIds":["separate"]}`, `{"OperationTasks":null}`, `{}`, `{"Data":{"TaskIds":[]}}`, `{"Data":{"TaskIds":null}}`} {
		for _, enabled := range []bool{false, true} {
			if err := validateSkillMutationTaskGroup([]byte(body), enabled); err != nil {
				t.Fatalf("valid/no-op group changed: %v", err)
			}
		}
	}
	for _, body := range []string{`{"OperationTasks":[{"TaskId":"known"},null]}`, `{"OperationTasks":[{"TaskId":"known"},{}]}`, `{"OperationTasks":[{"TaskId":"known"},{"TaskId":null}]}`, `{"OperationTasks":[{"TaskId":"known"},{"TaskId":false}]}`, `{"OperationTasks":[{"TaskId":"known"},{"TaskId":[]}]}`, `{"OperationTasks":[{"TaskId":"known"},{"TaskId":"\u2003"}]}`} {
		var b *model.BusinessError
		if err := validateSkillMutationTaskGroup([]byte(body), false); !errors.As(err, &b) || b.Code != "PROTOCOL_ERROR" || b.Outcome != "unknown" {
			t.Fatalf("invalid original group accepted: %v", err)
		}
	}
}

func TestSkillMutationTaskGroupAliasesMatchTypedJSON(t *testing.T) {
	for _, body := range []string{`{"operationTasks":[{"taskId":"opaque"}]}`, `{"OPERATIONTASKS":[{"TASKID":"opaque"}]}`, `{"operationta\u017fks":[{"tas\u212aid":"opaque"}]}`} {
		if err := validateSkillMutationTaskGroup([]byte(body), false); err != nil {
			t.Fatalf("existing single typed alias rejected: %v", err)
		}
	}
	for _, body := range []string{`{"data":{"taskIds":["opaque"]}}`, `{"DATA":{"TASKIDS":["opaque"]}}`, `{"data":{"tas\u212aids":["opaque"]}}`} {
		if err := validateSkillMutationTaskGroup([]byte(body), true); err != nil {
			t.Fatalf("existing enabled alias rejected: %v", err)
		}
	}
	for _, body := range []string{`{"OperationTasks":[],"operationTasks":[{"TaskId":"known"},{"taskId":""}]}`, `{"OperationTasks":[{"TaskId":"known","taskId":""}]}`, `{"operationTasks":[{"TaskId":null,"TaskId":"known"}]}`} {
		var b *model.BusinessError
		if err := validateSkillMutationTaskGroup([]byte(body), false); !errors.As(err, &b) || b.Code != "PROTOCOL_ERROR" || b.Outcome != "unknown" {
			t.Fatalf("ambiguous aliases accepted: %v", err)
		}
	}
	for _, body := range []string{`{"Data":{"TaskIds":[]},"data":{"taskIds":["known",""]}}`, `{"data":{"TaskIds":[],"taskIds":["known",""]}}`, `{"data":{"TaskIds":null,"TaskIds":["known"]}}`} {
		var b *model.BusinessError
		if err := validateSkillMutationTaskGroup([]byte(body), true); !errors.As(err, &b) || b.Code != "PROTOCOL_ERROR" || b.Outcome != "unknown" {
			t.Fatalf("ambiguous enabled aliases accepted: %v", err)
		}
	}
}
