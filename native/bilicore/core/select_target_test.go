package core

import "testing"

func TestSelectUgcTarget(t *testing.T) {
	info := &BilibiliVideoInfo{
		Cid: 101,
		Pages: []BilibiliVideoPage{
			{Cid: 101, Page: 1, Duration: 120},
			{Cid: 202, Page: 2, Duration: 3600},
			{Cid: 303, Page: 3, Duration: 300},
		},
	}
	for _, tc := range []struct {
		name     string
		cid      int64
		page     int
		wantCid  int64
		wantPage int
	}{
		{"cid 命中第二 P", 202, 0, 202, 2},
		{"仅传 page 定位第二 P", 0, 2, 202, 2},
		{"旧 cid 不在分 P 中时按 page 定位", 999, 3, 303, 3},
		{"cid 与 page 冲突时以命中的 cid 为准", 303, 2, 303, 3},
		{"page 超出范围落最后一 P", 0, 99, 303, 3},
		{"都未传时默认首 P", 0, 0, 101, 1},
		{"旧 cid 且没有 page 时原样返回，由调用方报错", 999, 0, 999, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if cid, page := selectUgcTarget(info, tc.cid, tc.page); cid != tc.wantCid || page != tc.wantPage {
				t.Fatalf("got (%d,%d), want (%d,%d)", cid, page, tc.wantCid, tc.wantPage)
			}
		})
	}
}
