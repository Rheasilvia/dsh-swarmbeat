export function active(start, end, minute) {
  return start < end
    ? minute >= start && minute < end
    : start > end && (minute >= start || minute <= end)
}
