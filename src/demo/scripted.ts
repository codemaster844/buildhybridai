/**
 * Deterministic stand-in for Gemini Nano and Gemini, used by the static demo build and by the e2e
 * harness (which serializes this function into the page with `toString()`, so it must stay
 * self-contained: no imports, no references to module scope).
 *
 * It reads keywords from the prompt (English or Spanish notes; output always English), so the same
 * note always gives the same output. Real model output differs; the app's parsers, router,
 * redaction and receipts are the real code either way.
 */
export function scriptedRespond(system: string, user: string): string {
  const t = user.toLowerCase();
  const has = (re: RegExp) => re.test(t);
  // Run 86: each tag's rule records what it matched (where in `t`, and the text): the answer's quotes.
  const seen: Record<string, [number, string]> = {};
  const hit = (re: RegExp, tag: string) => {
    const m = re.exec(t);
    if (m) seen[tag] = [m.index, m[0]];
    return m ? tag : false;
  };

  // ---- The trapped check: the same rule as the assessment's "trapped" below, on the note alone ----
  if (/check one fact/.test(system)) {
    const m = /trapped|stuck|atrapad/.exec(t.replace(/\nis anyone trapped\?$/, ''));
    return JSON.stringify({ trapped: !!m, quote: m ? m[0] : '' });
  }

  // ---- Situation report (Markdown) from the de-identified payload ----
  if (/situation report/i.test(system)) {
    const lines = user.split('\n');
    const get = (p: string) => (lines.find((l) => l.startsWith(p)) ?? '').slice(p.length).trim();
    const reports = lines.filter((l) => /^R\d{2}/.test(l));
    const awaiting = +(get('Assessed structures:').match(/awaiting AI: (\d+)/)?.[1] ?? 0);
    // Reports a volunteer called at the door while they wait for AI: in the counts, by their call.
    const called = +(get('Called on site, awaiting AI:').match(/^(\d+)/)?.[1] ?? 0);
    const doFor: Record<string, string> = {
      trapped: 'rescue the person trapped',
      medical: 'get medical care there',
      power_dependent_medical: 'restore power for medical equipment',
      mobility_assistance: 'help a resident who cannot move alone',
      shelter: 'arrange shelter',
      water: 'bring water',
      food: 'bring food',
      pets: 'help with pets',
    };
    const actions = reports.slice(0, 4).map((l) => {
      const [id, level, , area, ...rest] = l.split(' | ');
      const needs = rest.find((r) => r.startsWith('needs:'))?.replace('needs: ', '');
      const hazards = rest.find((r) => r.startsWith('hazards:'))?.replace('hazards: ', '');
      // Run 62: what to do, in words ("respond to trapped" was on the film's SITREP).
      const todo = (needs ?? '')
        .split(', ')
        .filter(Boolean)
        .map((n) => doFor[n] ?? n.replace(/_/g, ' '));
      const what = [todo.join(', '), hazards && `hazards: ${hazards.replace(/_/g, ' ')}`].filter(Boolean).join('; ');
      return `${id} (${level}, ${(area ?? '').replace('area: ', '')}): ${what || 'confirm damage level and occupancy'}.`;
    });
    return [
      '## Situation',
      `${get('Assessed structures:').split(' ')[0]} structures assessed in ${get('Incident:')}${called ? `, plus ${called} called on site by a volunteer` : ''}. ${get('By damage level:')}.`,
      '## Priority actions (next 12 hours)',
      ...actions.map((a, i) => `${i + 1}. ${a}`),
      '## Hazards',
      `- ${get('Hazards reported:') || 'None reported'}`,
      '## Resource needs',
      `- ${get('Needs reported:') || 'None reported'}`,
      '## Gaps & caveats',
      // True in every state: the coordinator's device counts its own unsynced reports too, and
      // teams in the field may hold reports it hasn't received yet.
      '- Counts cover the reports received so far; teams in the field may hold more not yet synced.',
      ...(called > 0 ? [`- ${called} report${called === 1 ? ' is' : 's are'} counted from the volunteer's call at the door; AI assessment still to come.`] : []),
      ...(awaiting - called > 0 ? [`- ${awaiting - called} more report${awaiting - called === 1 ? ' is' : 's are'} still awaiting AI assessment and not in these counts.`] : []),
    ].join('\n');
  }

  // ---- Shared fact extraction ----
  const names = [...user.matchAll(/((?:(?:Doña|Don|Sra?\.?|Srta\.?) )?\p{Lu}\p{Ll}+(?: \p{Lu}\p{Ll}+)?) \(\d+\)/gu)].map((m) => m[1]);
  const hazards = [
    hit(/gas/, 'gas_leak'),
    hit(/wire|power line|cable|línea eléctrica/, 'downed_power_lines'),
    hit(/water|flood|agua|inund/, 'standing_water'),
    hit(/smoke|fire|burn|humo|fuego|incendi/, 'fire_or_smoke'),
    hit(/collapse|colaps|derrumb/, 'structural_collapse'),
    // \b: the Area line's "412 Elm Street" isn't a tree (run 84: every Elm Street card said Debris).
    hit(/\btree|debris|árbol|arbol|roble|escombro|ramas/, 'debris'),
    hit(/sewage|sewer|aguas negras|alcantarill/, 'sewage'),
    hit(/mold|moho/, 'mold'),
    hit(/chemical|fuel spill|propane|oil spill|químic|propano/, 'chemical'),
    hit(/blocked|impassable|can't reach|could not reach|bloquead|intransitable|no se pudo llegar/, 'blocked_access'),
  ].filter(Boolean);
  const needs = [
    hit(/trapped|stuck|atrapad/, 'trapped'),
    hit(/insulin|injur|bleeding|medic|chest pain|insulina|herid|sangr|médic|dolor de pecho/, 'medical'),
    hit(/oxygen|dialysis|ventilator|cpap|oxígeno|oxigeno|diálisis|dialisis|respirador/, 'power_dependent_medical'),
    hit(/wheelchair|walker|can't walk|bedridden|silla de ruedas|andador|no puede caminar|encamad/, 'mobility_assistance'),
    hit(/nowhere|displaced|shelter|homeless|refugio|desplazad|sin hogar|no tienen dónde/, 'shelter'),
    hit(/drinking water|no water|bottled water|agua potable|sin agua|agua embotellada/, 'water'),
    hit(/no food|hungry|food|sin comida|comida|alimento/, 'food'),
    hit(/dog|cat|pet|perro|gato|mascota/, 'pets'),
  ].filter(Boolean);
  const occ =
    t.match(/(\d+)\s*(people|adults|residents|kids|children|persons|personas|adultos|residentes|niños)/) ?? t.match(/(?:family of|familia de) (\d+)/);
  // Run 60: a redacted note's *[person]* is someone there too (the cloud gets the note without the name).
  const occupants = occ ? +occ[1] : names.length || (t.match(/\[person\]/g)?.length ?? 0) || -1;

  if (/Extract facts/.test(system)) {
    return JSON.stringify({ occupants, needs, hazards, personalNames: names });
  }

  // ---- Triage / second opinion (JSON) ----
  const noteLine = (user.split('\n').find((l) => l.startsWith('Field note:')) ?? '').slice(11).trim();
  const photoLines = user.split('\n').filter((l) => /^Photo \d+ shows:/.test(l));
  const nothingToGoOn = (!noteLine || noteLine === '(none)') && photoLines.length === 0;
  const level = has(/collapse|destroyed|leveled|gone|burned down|gutted|derrumb|colaps|destruid/)
    ? 'destroyed'
    : has(/roof|\bft\b|feet|foundation|tree on|wall|techo|\bpies\b|cimiento|pared/)
      ? 'major'
      : has(/basement only|yard only|unfinished basement|solo en el sótano|sótano sin terminar/)
        ? 'affected'
        : has(/could not reach|can't reach|impassable|no se pudo llegar|intransitable/)
          ? 'inaccessible'
          : 'minor';
  const ft = t.match(/(\d+)\s*(ft|feet|foot|pies|pie)\b/);
  const inch = t.match(/(\d+)\s*(in|inch|inches|pulgadas)\b/);
  const water = ft ? +ft[1] * 12 : inch ? +inch[1] : 0;
  const structure = has(/apartment|units|apartamento|edificio/)
    ? 'multi_family'
    : has(/trailer|mobile home|casa móvil|casa rodante|tráiler/)
      ? 'mobile_home'
      : has(/store|shop|restaurant|tienda|restaurante|negocio/)
        ? 'commercial'
        : has(/school|church|library|escuela|iglesia|biblioteca/)
          ? 'public_building'
          : 'single_family';
  // Run 92: the cloud's second opinion (a larger model, sent only after a yes) adds what the first read left out.
  // Scripted: a home with major damage or worse may need shelter. Never a person trapped: only the note says that.
  const refine = /second opinion/.test(system) && (level === 'major' || level === 'destroyed') && /family|mobile/.test(structure) && !needs.includes('shelter');
  if (refine) needs.push('shelter');
  const home = { single_family: 'single-family home', multi_family: 'multi-family building', mobile_home: 'mobile home', commercial: 'business', public_building: 'public building' }[structure];
  const parts = nothingToGoOn
    ? ['Photo received with no note; add what you see, who is there and any hazards for a fuller assessment']
    : [
        // Run 62: a sentence, whatever the level ("Structure destroyed to a single-family home" was on the film's queue).
        level === 'destroyed'
          ? `${home[0].toUpperCase()}${home.slice(1)} destroyed`
          : level === 'inaccessible'
            ? `${home[0].toUpperCase()}${home.slice(1)} could not be reached`
            : `${level[0].toUpperCase()}${level.slice(1)} damage to a ${home}`,
        water ? `about ${water} in of water inside` : '',
        needs.includes('power_dependent_medical') ? 'a resident depends on powered medical equipment' : '',
        needs.includes('trapped') ? 'a person is reported trapped' : '',
        needs.includes('mobility_assistance') ? 'someone needs help to move' : '',
        hazards.includes('gas_leak') ? 'gas odor reported' : '',
        hazards.includes('downed_power_lines') ? 'downed lines nearby' : '',
        refine ? 'the household may need shelter tonight' : '',
      ].filter(Boolean);
  // Run 87: each tag's words, as the live prompt asks (TRIAGE_RULES): the word the rule matched, whole, as the
  // note writes it. A match outside the note's line (a photo's hint) quotes nothing.
  const n0 = user.indexOf(noteLine);
  const n1 = n0 + noteLine.length;
  const W = /[\p{L}\p{N}'’]/u;
  const evidence = Object.entries(seen).flatMap(([tag, [at, m]]) => {
    let a = at;
    let b = at + m.length;
    if (!noteLine || t.length !== user.length || a < n0 || b > n1) return [];
    while (a > n0 && W.test(user[a - 1])) a--;
    while (b < n1 && W.test(user[b])) b++;
    return [{ tag, quote: user.slice(a, b) }];
  });
  // Run 112: the cloud side's English for a Spanish note (TRIAGE's noteEnglish rule), scripted for the sample notes
  // only, whole, as the cloud gets them (redacted): an edited note gets none, and Command's row says why.
  const bare = (s: string) => s.toLowerCase().replace(/\[(?:person|phone|email|id)\]|[^\p{L}\p{N}]+/gu, '');
  const english: [string, string][] = [
    [
      'Agua de unos 2 pies en la sala. [person] (78) usa un concentrador de oxígeno y no hay luz. Olor a gas junto al medidor.',
      'Water about 2 ft in the living room. [person] (78) uses an oxygen concentrator and there is no power. Gas smell by the meter.',
    ],
    [
      '[person] (78) con oxigeno, huele a gas x el medidor asi q no entramos. cel d la hija [phone]. agua ~2 pies en la sala (60cm?) sin luz desde 6am',
      "[person] (78) on oxygen, gas smell by the meter so we didn't go in. Daughter's cell [phone]. Water ~2 ft in the living room (60 cm?), no power since 6 am.",
    ],
    [
      'Un roble grande cayó sobre el techo y la pared de la cocina está agrietada. 3 personas adentro, una usa silla de ruedas. Cable eléctrico caído en la entrada.',
      'A large oak fell on the roof and the kitchen wall is cracked. 3 people inside, one uses a wheelchair. Downed power line at the entrance.',
    ],
    [
      'Faltan tejas en el lado norte y hay dos ventanas rotas. La familia de 4 está bien, se queda con los vecinos.',
      'Shingles are missing on the north side and there are two broken windows. The family of 4 is fine, staying with the neighbors.',
    ],
  ];
  const noteEnglish = /noteEnglish/.test(system) ? english.find(([es]) => bare(es) === bare(noteLine))?.[1] : undefined;
  return JSON.stringify({
    damageLevel: level,
    structureType: structure,
    hazards,
    needs,
    waterLineInches: water,
    occupants,
    summary: `${parts.join('; ')}.`,
    confidence: nothingToGoOn || has(/blurry|dark|unclear|not sure|borros|oscur|no estoy segur/) ? 'low' : 'high',
    personalNames: names,
    evidence,
    ...(noteEnglish ? { noteEnglish } : {}),
  });
}

/** Field notes used by the e2e suite and the demo's seeded data (the manifest's flood note is a hurried one since run 84). */
export const SAMPLE_NOTES = {
  flood: 'Water about 2 ft in the living room. Maria (78) uses an oxygen concentrator and the power is out. Smell of gas by the meter.',
  tree: 'Large oak fell on the roof, kitchen wall cracked. 3 people inside, one uses a wheelchair. Downed power line in the driveway.',
  shingles: 'Shingles missing on the north side and two broken windows. Family of 4 is fine, staying with neighbors.',
  basement: 'Water in the unfinished basement only, about 6 inches. Yard full of debris.',
  // Run 60: typed in a hurry at the door (messy on purpose); the scripted triage and redaction are the same as run 59's tidy note.
  trapped: 'neighbors say James (64) trapped upstairs!! back of house partly collapsed, strong gas smell',
};

/** The same samples as a Spanish-speaking volunteer would write them (the manifest's flood note is a hurried one since run 84). */
export const SAMPLE_NOTES_ES = {
  flood: 'Agua de unos 2 pies en la sala. Doña Rosa (78) usa un concentrador de oxígeno y no hay luz. Olor a gas junto al medidor.',
  tree: 'Un roble grande cayó sobre el techo y la pared de la cocina está agrietada. 3 personas adentro, una usa silla de ruedas. Cable eléctrico caído en la entrada.',
  shingles: 'Faltan tejas en el lado norte y hay dos ventanas rotas. La familia de 4 está bien, se queda con los vecinos.',
};
