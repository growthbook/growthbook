// "Good evening, Ana" from the local hour and a full name; no comma without a name.
export function greeting(hour: number, name: string): string {
  const part = hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  const first = name.trim().split(/\s+/)[0];
  return first ? `Good ${part}, ${first}` : `Good ${part}`;
}

// "Priya Shah" → "Priya S."; a single word or an email stays as it is.
export function shortName(full: string): string {
  const parts = full.trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : full;
}
