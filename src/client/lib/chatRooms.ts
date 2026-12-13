/** The rooms that match what was typed: by program name or code. Pure, so it is tested alone. */
export function filterRooms<T extends { programCode: string; programName: string }>(
  rooms: T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (q === "") return rooms;
  return rooms.filter(
    (r) => r.programName.toLowerCase().includes(q) || r.programCode.toLowerCase().includes(q),
  );
}
