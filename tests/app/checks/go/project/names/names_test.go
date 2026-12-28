package names

import (
	"strings"
	"testing"
)

func TestANameStaysAsItIs(t *testing.T) {
	if strings.TrimSpace("lunch") != "lunch" {
		t.Fail()
	}
}
