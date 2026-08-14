function stringifyCanonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stringifyCanonicalJson).join(",")}]`
  if (!value || typeof value !== "object") return JSON.stringify(value) ?? "null"
  return `{${Object.entries(value)
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${stringifyCanonicalJson(item)}`)
    .join(",")}}`
}

export function stableStringify(value: unknown): string {
  const serialized = JSON.stringify(value)
  return stringifyCanonicalJson(serialized === undefined ? null : JSON.parse(serialized))
}
