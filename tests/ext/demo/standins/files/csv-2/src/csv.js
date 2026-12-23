// CSV text as RFC 4180 describes it: a field with a comma, a quote or a line break is quoted.
function quote(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function renderCsv(columns, rows) {
  return [columns, ...rows.map((row) => columns.map((column) => row[column]))]
    .map((cells) => cells.map(quote).join(","))
    .join("\r\n");
}
