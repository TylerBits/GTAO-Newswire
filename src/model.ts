// The shape the card designer reads. toDesignData() in adapter.ts fills it from the weekly sources.
import type { Salvage } from './sources';

export interface IGTABonus {
  multiplier: string;
  activity: string;
}

export interface IGTADiscount {
  pct: number;
  vehicles: string[];
}

export interface IGTAGroup<T> {
  headerLabel: string;
  items: T[];
}

export interface IGTARaceSubgroup {
  label: string;
  lines: string[];
}

export interface IGTACarMeetEntry {
  role: 'hsw' | 'prize_ride' | 'test_track';
  text: string;
}

export interface IGTAData {
  weekDates?: string;
  summary?: string;
  bonuses: IGTABonus[];
  discounts: IGTADiscount[];
  bonusGroups: IGTAGroup<IGTABonus>[];
  discountGroups: IGTAGroup<IGTADiscount>[];
  rewardGroups: IGTAGroup<string>[];
  weeklyChallenge?: string;
  whatsNew?: string;
  gunVan?: string;
  salvage?: Salvage[];
  salvageMultiplier?: number;
  freeVehicles: string[];
  removed?: string[];
  fibPriority?: string[];
  heistTargets?: string[];
  carMeet?: string[];
  carMeetEntries?: IGTACarMeetEntry[];
  luckyWheel?: string[];
  raceSubgroups?: IGTARaceSubgroup[];
  gtaPlus?: string;
  source?: { name: string; url: string };
}
