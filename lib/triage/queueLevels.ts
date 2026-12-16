import type { Level } from "./types";

export type QueueLevel = "EMERGENCY" | Level;
export type VitalLevel = Exclude<QueueLevel, "PRIORITY">;
export type QueueLevelReason = "senior" | "pwd" | "pregnant" | "complaint" | "vital" | "red_flag";

const QUEUE_LEVEL_RANK: Record<QueueLevel, number> = {
  REGULAR: 0,
  PRIORITY: 1,
  URGENT: 2,
  EMERGENCY: 3,
};

export interface QueueSortable {
  level: QueueLevel;
  createdAt?: number;
  queueNumber?: number;
  id?: string;
}

export function compareQueueEntries(a: QueueSortable, b: QueueSortable): number {
  const levelDifference = QUEUE_LEVEL_RANK[b.level] - QUEUE_LEVEL_RANK[a.level];
  if (levelDifference !== 0) return levelDifference;

  const timeDifference = (a.createdAt ?? 0) - (b.createdAt ?? 0);
  if (timeDifference !== 0) return timeDifference;

  const numberDifference = (a.queueNumber ?? 0) - (b.queueNumber ?? 0);
  return numberDifference || (a.id ?? "").localeCompare(b.id ?? "");
}

export function getHighestQueueLevel<T extends QueueLevel>(
  levels: readonly T[],
  fallback: T,
): T {
  return levels.reduce(
    (highest, level) => compareQueueEntries({ level }, { level: highest }) < 0
      ? level
      : highest,
    fallback,
  );
}

export interface QueueLevelInput {
  complaintLevel?: Level;
  vitalLevels: readonly VitalLevel[];
  age: number;
  isPWD: boolean;
  isPregnant: boolean;
}

export interface QueueClassification {
  level: QueueLevel;
  reason: QueueLevelReason;
}

export interface QueueVitalReadings {
  systolic: number | null;
  diastolic: number | null;
  hr: number | null;
  temp: number | null;
  spo2: number | null;
}

export function hasCriticalVitalReadings({
  systolic,
  diastolic,
  hr,
  temp,
  spo2,
}: QueueVitalReadings): boolean {
  return (spo2 !== null && spo2 < 90)
    || (hr !== null && (hr < 50 || hr > 120))
    || (temp !== null && (temp < 35 || temp >= 38))
    || (systolic !== null && (systolic < 90 || systolic > 180))
    || (diastolic !== null && (diastolic < 60 || diastolic > 120));
}

export function getQueueClassification({
  complaintLevel = "REGULAR",
  vitalLevels,
  age,
  isPWD,
  isPregnant,
}: QueueLevelInput): QueueClassification {
  const strongestLevel = getHighestQueueLevel(
    [...vitalLevels, complaintLevel],
    "REGULAR",
  );

  if (strongestLevel !== "REGULAR") {
    return {
      level: strongestLevel,
      reason: complaintLevel === strongestLevel ? "complaint" : "vital",
    };
  }

  const isSenior = Number.isFinite(age) && age >= 60;
  if (isPWD) return { level: "PRIORITY", reason: "pwd" };
  if (isPregnant) return { level: "PRIORITY", reason: "pregnant" };
  if (isSenior) return { level: "PRIORITY", reason: "senior" };
  return { level: "REGULAR", reason: "complaint" };
}

export function getQueueLevel(input: QueueLevelInput): QueueLevel {
  return getQueueClassification(input).level;
}
