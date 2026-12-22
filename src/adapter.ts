// Maps the weekly sources (sources.ts) onto what the card designer reads.
import type { IGTAData } from './model';
import type { Weekly } from './sources';

/** A weekly multiplier on salvage values. Income and tow truck boosts do not change them. */
export function salvageMultiplier(bonuses: string[]): number {
  for (const b of bonuses) {
    const [, mult, what = ''] = b.match(/^\*\*(\d+)X\*\* (.*)$/) ?? [];
    if (mult && /salvage/i.test(what) && !/tow|income|daily/i.test(what)) return Number(mult);
  }
  return 1;
}

export function toDesignData(data: Weekly): IGTAData {
  const list = (label: string): string[] => data.extras.filter(([l]) => l === label).flatMap(([, items]) => items);

  const bonuses = data.bonuses.map((b) => {
    const [, multiplier = '2X', activity = b] = b.match(/^\*\*(\d+X)\*\* (.*)$/) ?? [];
    return { multiplier, activity };
  });

  const byPct = new Map<number, string[]>();
  for (const d of data.discounts) byPct.set(d.pct, [...(byPct.get(d.pct) ?? []), d.name]);

  const shop = (label: string) => (list(label).length ? [`**${label}**`, ...list(label)] : []);

  const task = data.prizeTask?.replace(/\s+to\s+win\b.*$/i, '').replace(/\.+$/, '');
  const carMeetEntries: NonNullable<IGTAData['carMeetEntries']> = [
    ...list('Prize Ride').map((name) => ({ role: 'prize_ride' as const, text: task ? `${task} to win the ${name}` : name })),
    ...list('HSW Test Ride').map((name) => ({ role: 'hsw' as const, text: name })),
  ];

  const gunVan = list('Gun Van').flatMap((item) =>
    item.startsWith('GTA+ free: ')
      ? item.slice(11).split(', ').map((name) => `${name} (Free for GTA+)`)
      : [item],
  );

  // The design has no GTA+ card, so the perks are listed with the unlocks.
  const gtaPlusLines = [
    ...list('GTA+ Free').map((i) => `GTA+ Free: ${i}`),
    ...list('GTA+ Bonuses').map((i) => `GTA+: ${i}`),
  ];

  return {
    bonuses,
    discounts: [...byPct].map(([pct, vehicles]) => ({ pct, vehicles })),
    bonusGroups: [],
    discountGroups: [],
    rewardGroups: gtaPlusLines.length ? [{ headerLabel: 'GTA+', items: gtaPlusLines }] : [],
    weeklyChallenge: list('Weekly Challenge')[0],
    gunVan: gunVan.join(' | ') || undefined,
    // Without the values table the source only names the cars.
    salvage: data.salvage?.length ? data.salvage : list('Salvage Yard').map((name) => ({ name, robbery: '', claimable: false })),
    salvageMultiplier: salvageMultiplier(data.bonuses),
    freeVehicles: [...shop('Premium Deluxe Motorsport'), ...shop('Luxury Autos')],
    removed: data.removed,
    fibPriority: list('FIB Priority File'),
    carMeetEntries,
    luckyWheel: list('Podium Vehicle'),
    gtaPlus: gtaPlusLines.length ? 'yes' : undefined,
    source: { name: data.source, url: data.url },
  };
}
