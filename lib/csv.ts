// CSV生成ユーティリティ（Excelで開く前提）

// セル値のエスケープ。
// - ダブルクォート・カンマ・改行を含む場合はクォートし、内部の " は "" にする
// - = + - @ やタブ/CRで始まる値は数式として解釈されうるため、先頭に ' を付けて無害化する
//   （CSVインジェクション対策。数値として渡された値は対象外）
export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value == null) return "";
  if (typeof value === "number") return String(value);
  let text = value;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

// 行配列からCSV文字列を作る。Excelで文字化けしないようBOM付き・CRLF改行。
export function buildCsv(rows: (string | number | null | undefined)[][]): string {
  return "\uFEFF" + rows.map(row => row.map(escapeCsvCell).join(",")).join("\r\n") + "\r\n";
}
