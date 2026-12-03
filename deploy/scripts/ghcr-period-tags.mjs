const dayMs = 86_400_000;

export function weeklyTag(date) {
  // The Thursday in an ISO week determines its week-year.
  const thursday = new Date(date);
  thursday.setUTCHours(0, 0, 0, 0);
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
  const year = thursday.toISOString().slice(0, 4);
  const yearStart = new Date(`${year}-01-01T00:00:00Z`);
  const week = Math.ceil(((thursday - yearStart) / dayMs + 1) / 7);
  return `weekly-${year}-W${String(week).padStart(2, "0")}`;
}

export function currentPeriodTags(date) {
  return [weeklyTag(date), `monthly-${date.toISOString().slice(0, 7)}`];
}

// First UTC date on which the tag no longer protects its version.
export function periodTagExpiry(tag) {
  const weekly = /^weekly-(\d{4})-W(\d{2})$/.exec(tag);
  if (weekly) {
    const [, year, week] = weekly;
    const monday = new Date(`${year}-01-04T00:00:00Z`);
    monday.setUTCDate(
      monday.getUTCDate() -
        ((monday.getUTCDay() || 7) - 1) +
        (Number(week) - 1) * 7,
    );
    if (weeklyTag(monday) !== tag) return null;
    monday.setUTCDate(monday.getUTCDate() + 91);
    return monday;
  }
  const monthly = /^monthly-(\d{4})-(0[1-9]|1[0-2])$/.exec(tag);
  if (!monthly) return null;
  const [, year, month] = monthly;
  const expiry = new Date(`${year}-${month}-01T00:00:00Z`);
  expiry.setUTCFullYear(expiry.getUTCFullYear() + 1);
  return expiry;
}
