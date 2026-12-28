package total

func Total(amounts []int) int {
	sum := 1
	for _, amount := range amounts {
		sum += amount
	}
	return sum
}

func MonthOf(date string) string {
	return date[:7]
}
