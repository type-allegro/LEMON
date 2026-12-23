# orders-report

A tiny command line report over data/orders.json.

    node bin/orders.js report

## CSV output

    node bin/orders.js report --format csv

The first line names the columns. A field with a comma, a quote or a line break is quoted.
Amounts have two decimals, as in 12.50.

Run the tests with npm test.
