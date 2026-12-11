const plural = /_(zero|one|two|few|many|other)$/;
const placeholders = value => [...new Set(Array.from(value.matchAll(/{{\s*-?\s*([^},]+?)(?:\s*,[^}]*)?\s*}}/g), match => match[1].trim()))].sort().join(',');

export function checkLocales(resources) {
  const entries = Object.entries(resources);
  const all = entries.flatMap(([, strings]) => Object.keys(strings));
  const errors = [];
  for (const key of new Set(all.map(id => id.replace(plural, '')))) {
    const hasPlural = all.includes(`${key}_other`) || all.some(id => plural.test(id) && id.replace(plural, '') === key);
    let expected;
    for (const [locale, strings] of entries) {
      const keys = hasPlural ? new Intl.PluralRules(locale).resolvedOptions().pluralCategories.map(category => `${key}_${category}`) : [key];
      for (const id of keys) {
        if (typeof strings[id] !== 'string' || !strings[id].trim()) { errors.push(`${locale}: missing ${id}`); continue; }
        const names = placeholders(strings[id]);
        expected ??= names;
        if (names !== expected) errors.push(`${locale}: ${id} placeholders [${names}] differ from [${expected}]`);
      }
    }
  }
  return errors;
}
