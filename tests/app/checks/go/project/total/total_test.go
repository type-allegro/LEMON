package total

import "testing"

func TestAddsTheAmounts(t *testing.T) {
	if got := Total([]int{2, 3}); got != 5 {
		t.Errorf("Total(2, 3) = %d, want 5", got)
	}
}

func TestMonths(t *testing.T) {
	t.Run("keeps the month of a date", func(t *testing.T) {
		if got := MonthOf("2025-12-25"); got != "2025-12" {
			t.Errorf("MonthOf = %q", got)
		}
	})
	t.Run("adds nothing", func(t *testing.T) {
		if got := Total(nil); got != 0 {
			t.Fatalf("Total() = %d, want 0", got)
		}
	})
}
