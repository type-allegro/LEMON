from notes.total import month_of, total


def test_adds_the_amounts():
    assert total([2, 3]) == 5


class TestMonths:
    def test_keeps_the_month_of_a_date(self):
        assert month_of("2025-12-25") == "2025-12"

    def test_reads_a_short_date(self):
        assert month_of("25-12") == "2025-12"
