package main

import (
	"fmt"

	"example.com/poly/svc/internal/handler"
)

func main() {
	fmt.Println(handler.Handle("poly"))
}
