export function getTenderRelevance(title: string, authority: string): 'High Fit' | 'Civil Match' | 'General' {
  const text = `${title} ${authority}`.toLowerCase();
  if (/\b(ugd|sewer|sewage|drainage|drains?|swd|storm\s*water|water|wtp|stp|reservoir|elsr|buildings?|interiors?)\b/.test(text)) return 'High Fit';
  if (/\b(civil|construction|roads?|culverts?|bridges?|pipelines?|irrigation|infrastructure|renovation)\b/.test(text)) return 'Civil Match';
  return 'General';
}
