// Numeric levels run 0..NUMERIC_STEPS: red at 0, yellow at the middle level, green at NUMERIC_STEPS, like an Excel 3-color scale
const NUMERIC_STEPS = 20;
const RED = [239, 68, 68];
const YELLOW = [234, 179, 8];
const GREEN = [34, 197, 94];
// Date levels follow the numeric levels, from farthest to nearest
const DATE_COLORS = ['rgba(59,130,246,0.12)', 'rgba(59,130,246,0.25)', 'rgba(59,130,246,0.4)', 'rgba(59,130,246,0.6)'];
/** Cell backgrounds: red (level 0) through yellow (level 10) to green (level 20), then blue for dates by distance in days from today, past or future, from farthest (level 21) to nearest (level 24). */
export const LEVEL_COLORS = [...Array.from({ length: NUMERIC_STEPS + 1 }, (_, level) => {
  const t = level / NUMERIC_STEPS * 2;
  const [from, to, part] = t <= 1 ? [RED, YELLOW, t] : [YELLOW, GREEN, t - 1];
  return `rgba(${from.map((channel, index) => Math.round(channel + (to[index]! - channel) * part)).join(',')},0.5)`;
}), ...DATE_COLORS];
const CIRCLE_LEVELS: Record<string, number> = { '🔴': 0, '🟡': NUMERIC_STEPS / 2, '🟢': NUMERIC_STEPS };
// Leading number after an optional `~` or `$`, trailing text like ` ms` or ` (1.2x)` is ignored.
// A `K`, `k`, `M`, `B` or `T` right after the number scales it, so `983K` < `1M`. A longer unit like `MB` does not.
const RE_NUMBER = /^[~$]*([-+]?\d[\d,]*(?:\.\d+)?)(?:([KkMBT])(?![A-Za-z]))?/;
const SUFFIX_SCALES: Record<string, number> = { K: 1e3, k: 1e3, M: 1e6, B: 1e9, T: 1e12 };
const RE_PLACEHOLDER = /^(-+|–|—)$/;
const RE_DATE = /^\d{4}-\d{2}-\d{2}/;
// Largest distance in days from today, past or future, per date level, from the last level (24) down to level 21, farther dates get no color
const DATE_AGES = [30, 90, 180, 365];

/**
 * Level per body cell from trimmed cell texts, undefined = no color.
 * Circle cells take the circle's level. Numeric columns scale min..median..max to red..yellow..green, `↓` in the header flips it.
 * Columns where each cell starts with `YYYY-MM-DD` shade by distance in days from today, past or future, instead, see DATE_AGES.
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
        const age = Math.abs(Date.now() - Date.parse(cell.text.slice(0, 10))) / 864e5;
        const step = DATE_AGES.findIndex(days => age <= days);
        if (step >= 0) levels[cell.index]![column] = LEVEL_COLORS.length - 1 - step;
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
    const sorted = numeric.map(cell => cell.value).sort((a, b) => a - b);
    const min = sorted[0]!;
    const max = sorted[sorted.length - 1]!;
    if (max === min) return;
    const middle = sorted.length >> 1;
    const med = sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
    for (const cell of numeric) {
      const v = cell.value;
      // Fraction along the scale: min..med maps to 0..0.5, med..max to 0.5..1
      const t = v < med ? 0.5 * (v - min) / (med - min) : v > med ? 0.5 + 0.5 * (v - med) / (max - med) : (med === min ? 0 : med === max ? 1 : 0.5);
      const level = Math.round(t * NUMERIC_STEPS);
      levels[cell.index]![column] = head.includes('↓') ? NUMERIC_STEPS - level : level;
    }
  });
  return { levels, numericColumns };
}
