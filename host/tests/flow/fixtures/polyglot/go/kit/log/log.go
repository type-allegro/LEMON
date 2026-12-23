package log

import "fmt"

func Line(text string) string {
	return fmt.Sprintf("[poly] %s", text)
}
