const FORMULA_PREFIX_PATTERN = /^\s*[=+\-@]/;
const CONTROL_PREFIX_PATTERN = /^[\t\r\n]/;

/** 防止用户可控文本在 Excel、WPS 等表格软件中被解释为公式。 */
export function neutralizeSpreadsheetCell(value: string) {
  if (
    FORMULA_PREFIX_PATTERN.test(value) ||
    CONTROL_PREFIX_PATTERN.test(value)
  ) {
    return `'${value}`;
  }
  return value;
}
