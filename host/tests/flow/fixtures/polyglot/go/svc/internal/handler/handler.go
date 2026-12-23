package handler

import (
	_ "embed"
	"strings"

	klog "example.com/poly/kit/log"
)

func Handle(name string) string {
	return klog.Line(strings.ToUpper(name))
}
