/** Cell backgrounds: red (level 0) to green (level 4), then blue for dates from oldest (level 5) to newest (level 8). */
export const LEVEL_COLORS = ['rgba(239,68,68,0.5)', 'rgba(249,115,22,0.5)', 'rgba(234,179,8,0.5)', 'rgba(132,204,22,0.5)', 'rgba(34,197,94,0.5)',
  'rgba(59,130,246,0.12)', 'rgba(59,130,246,0.25)', 'rgba(59,130,246,0.4)', 'rgba(59,130,246,0.6)'];
const CIRCLE_LEVELS: Record<string, number> = { '🔴': 0, '🟡': 2, '🟢': 4 };
// Leading number after an optional `~` or `$`, trailing text like ` ms` or ` (1.2x)` is ignored.
// A `K`, `k`, `M`, `B` or `T` right after the number scales it, so `983K` < `1M`. A longer unit like `MB` does not.
const RE_NUMBER = /^[~$]*([-+]?\d[\d,]*(?:\.\d+)?)(?:([KkMBT])(?![A-Za-z]))?/;
const SUFFIX_SCALES: Record<string, number> = { K: 1e3, k: 1e3, M: 1e6, B: 1e9, T: 1e12 };
const RE_PLACEHOLDER = /^(-+|–|—)$/;
const RE_DATE = /^\d{4}-\d{2}-\d{2}/;
// Oldest age in days per date level, from level 8 down to level 5, older dates get no color
const DATE_AGES = [7, 30, 90, 180];

/**
 * Level per body cell from trimmed cell texts, undefined = no color.
 * Circle cells take the circle's level. Numeric columns scale min..max to red..green, `↓` in the header flips it.
 * Columns where each cell starts with `YYYY-MM-DD` shade by age from today instead, see DATE_AGES.
 * numericColumns lists the header columns holding numbers.
 */
export function cellLevels(header: string[], rows: string[][]): { levels: Array<Array<number | undefined>>; numericColumns: number[] } {
  const levels: Array<Array<number | undefined>> = rows.map(row => row.map(() => undefined));
  const numericColumns: number[] = [];
  header.forEach((head, column) => {
    const cells = rows.map((row, index) => ({ index, text: row[column] ?? '' }))
      .filter(cell => cell.text && !RE_PLACEHOLDER.test(cell.text));
    if (cells.length > 0 && cells.every(cell => RE_DATE.test(cell.text))) {
      for (const cell of cells) {
        const age = (Date.now() - Date.parse(cell.text.slice(0, 10))) / 864e5;
        const step = DATE_AGES.findIndex(days => age <= days);
        if (step >= 0) levels[cell.index]![column] = 8 - step;
      }
      return;
    }
    const numeric: Array<{ index: number; value: number }> = [];
    for (const cell of cells) {
      const circle = CIRCLE_LEVELS[[...cell.text][0] ?? ''];
      const number = RE_NUMBER.exec(cell.text);
      if (circle !== undefined) levels[cell.index]![column] = circle;
      else if (number) numeric.push({ index: cell.index, value: parseFloat(number[1]!.replace(/,/g, '')) * (SUFFIX_SCALES[number[2] ?? ''] ?? 1) });
    }
    if (numeric.length === 0) return;
    numericColumns.push(column);
    const min = Math.min(...numeric.map(cell => cell.value));
    const max = Math.max(...numeric.map(cell => cell.value));
    if (max === min) return;
    for (const cell of numeric) {
      const level = Math.round((cell.value - min) / (max - min) * 4);
      levels[cell.index]![column] = head.includes('↓') ? 4 - level : level;
    }
  });
  return { levels, numericColumns };
}
