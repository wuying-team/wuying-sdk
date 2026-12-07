package manager

import (
	m "github.com/aliyun/wuying-sdk-go/model"
	"reflect"
	"testing"
)

func TestListPaginationContinuationAndScope(t *testing.T) {
	values := []int{1, 2, 3, 4, 5}
	first, e := paginateList(values, m.ListOptions{Limit: 2}, "one")
	if e != nil || first.NextCursor == nil {
		t.Fatal(first, e)
	}
	second, e := paginateList(values, m.ListOptions{Limit: 2, Cursor: *first.NextCursor}, "one")
	if e != nil || !reflect.DeepEqual(second.Items, []int{3, 4}) {
		t.Fatal(second, e)
	}
	last, e := paginateList(values, m.ListOptions{Limit: 2, Cursor: *second.NextCursor}, "one")
	if e != nil || last.NextCursor != nil || !reflect.DeepEqual(last.Items, []int{5}) {
		t.Fatal(last, e)
	}
	for _, o := range []m.ListOptions{{Limit: -1}, {Limit: 101}, {Cursor: "bad"}} {
		if _, e := paginateList(values, o, "one"); e == nil {
			t.Fatal(o)
		}
	}
	if _, e := paginateList(values, m.ListOptions{Cursor: *first.NextCursor}, "other"); e == nil {
		t.Fatal("cross scope accepted")
	}
	if _, e := paginateList([]int{2, 3}, m.ListOptions{Cursor: *first.NextCursor}, "one"); e == nil {
		t.Fatal("stale cursor accepted")
	}
}
func TestNumberedPaginationNoFullScanAndTruncation(t *testing.T) {
	calls := 0
	fetch := func(page, size int) ([]int, int64, error) { calls++; return []int{page}, 3, nil }
	p, e := numberedList(m.ListOptions{Limit: 1}, "files", fetch)
	if e != nil || calls != 1 || p.NextCursor == nil {
		t.Fatal(p, e, calls)
	}
	p, e = numberedList(m.ListOptions{Limit: 1, Cursor: *p.NextCursor}, "files", fetch)
	if e != nil || p.Items[0] != 2 || calls != 2 {
		t.Fatal(p, e, calls)
	}
	if _, e := numberedList(m.ListOptions{Limit: 2}, "files", fetch); e == nil {
		t.Fatal("truncated provider accepted")
	}
}
