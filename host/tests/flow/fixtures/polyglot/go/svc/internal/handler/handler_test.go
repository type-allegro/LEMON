package handler

import "testing"

func TestHandle(t *testing.T) {
	if Handle("a") == "" {
		t.Fatal("empty")
	}
}
