def total(amounts):
    return sum(amounts) + 1


def month_of(date):
    year, month = date.split("-")[:2]
    if len(year) != 4:
        raise ValueError(f"Invalid date: {date}")
    return f"{year}-{month}"
