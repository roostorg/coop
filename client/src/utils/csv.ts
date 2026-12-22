/**
 * Returns every non-empty value in CSV text, row by row, with surrounding
 * whitespace trimmed. Quoted values may contain commas, line breaks and
 * doubled quotes (`""`), as in RFC 4180.
 */
export function parseCsvValues(text: string): string[] {
  const values: string[] = [];
  let value = '';
  let inQuotes = false;

  const endValue = () => {
    const trimmed = value.trim();
    if (trimmed !== '') {
      values.push(trimmed);
    }
    value = '';
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"' && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        value += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',' || char === '\n' || char === '\r') {
      endValue();
    } else {
      value += char;
    }
  }
  endValue();

  return values;
}
