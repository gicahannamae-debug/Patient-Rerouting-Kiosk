import { connectFirestoreEmulator } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { createQueuePatient, type NewQueuePatient } from "@/lib/patientRecords";
import { getPatientAgeGroup } from "@/lib/patientDemographics";
import {
  CATEGORIES,
  PAIN_SCALE,
} from "@/lib/triage/clinicRouting.data";
import {
  evaluateTriage,
  LEVEL_RANK,
} from "@/lib/triage/triageEngine";
import {
  getHighestQueueLevel,
  getQueueClassification,
  type QueueLevel,
  type VitalLevel,
} from "@/lib/triage/queueLevels";
import type {
  Answers,
  Complaint,
  Cond,
  CountQuestion,
  Level,
  Range,
  Vitals,
} from "@/lib/triage/types";

type RawAnswers = Record<string, string | string[]>;
type VitalName = keyof Vitals;

interface Constraints {
  ages: Range[];
  vitals: Map<VitalName, Range[]>;
  counts: Map<string, Range[]>;
}

interface Candidate {
  input: NewQueuePatient;
  answers: RawAnswers;
  pain: number | null;
  age: number;
  vitals: Vitals;
  rawRationale: string;
  rawRecordLength: number;
  signature: string;
}

interface CapturedPatientWrite {
  patient: Record<string, unknown>;
}

const projectId = "opd-self-intake-kiosk";
const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080";
const [host, rawPort] = emulatorHost.split(":");
const port = Number(rawPort);

connectFirestoreEmulator(db, host, port);

function visitCondition(condition: Cond, output: Constraints): void {
  if ("all" in condition) {
    condition.all.forEach(child => visitCondition(child, output));
  } else if ("any" in condition) {
    condition.any.forEach(child => visitCondition(child, output));
  } else if ("not" in condition) {
    visitCondition(condition.not, output);
  } else if ("age" in condition) {
    output.ages.push(condition.age);
  } else if ("vital" in condition) {
    const ranges = output.vitals.get(condition.vital) ?? [];
    ranges.push(condition);
    output.vitals.set(condition.vital, ranges);
  } else if ("q" in condition && "num" in condition) {
    const ranges = output.counts.get(condition.q) ?? [];
    ranges.push(condition.num);
    output.counts.set(condition.q, ranges);
  }
}

function complaintConstraints(complaint: Complaint): Constraints {
  const constraints: Constraints = {
    ages: [],
    vitals: new Map(),
    counts: new Map(),
  };
  complaint.rules.forEach(rule => visitCondition(rule.when, constraints));
  return constraints;
}

function numericCandidates(
  ranges: Range[],
  min: number,
  max: number,
  step: number,
  defaults: number[],
): number[] {
  const values = new Set<number>([min, max, ...defaults]);
  const precision = step === 0.1 ? 1 : 0;
  const add = (value: number) => {
    const rounded = Number(value.toFixed(precision));
    if (rounded >= min && rounded <= max) values.add(rounded);
  };

  for (const range of ranges) {
    for (const boundary of [range.gt, range.gte, range.lt, range.lte]) {
      if (boundary === undefined) continue;
      add(boundary - step);
      add(boundary);
      add(boundary + step);
    }
  }

  return [...values].sort((a, b) => a - b);
}

function countCandidates(question: CountQuestion, ranges: Range[]): string[] {
  const step = question.decimal ? 0.1 : 1;
  const max = question.decimal ? 999.9 : 999;
  const values = numericCandidates(ranges, 0, max, step, []);
  return values.map(value => {
    if (!question.decimal) return String(Math.round(value)).padStart(3, "0");
    const [whole, fraction] = value.toFixed(1).split(".");
    return `${whole.padStart(3, "0")}.${fraction}`;
  });
}

function answerChoices(complaint: Complaint, constraints: Constraints): Array<[string, string | string[]][]> {
  return complaint.questions.map(question => {
    if (question.type === "single") {
      return question.options.map(option => [question.id, option.id]);
    }
    if (question.type === "multi") {
      const choices: string[][] = [];
      const limit = 1 << question.options.length;
      for (let mask = 0; mask < limit; mask++) {
        choices.push(question.options
          .filter((_option, index) => (mask & (1 << index)) !== 0)
          .map(option => option.id));
      }
      return choices.map(choice => [question.id, choice]);
    }
    return countCandidates(question, constraints.counts.get(question.id) ?? [])
      .map(value => [question.id, value]);
  });
}

function* enumerateAnswers(
  choices: Array<[string, string | string[]][]>,
  index = 0,
  answers: RawAnswers = {},
): Generator<RawAnswers> {
  if (index >= choices.length) {
    yield { ...answers };
    return;
  }
  for (const [id, value] of choices[index]) {
    answers[id] = value;
    yield* enumerateAnswers(choices, index + 1, answers);
  }
  delete answers[choices[index][0][0]];
}

function ageCandidates(ranges: Range[]): number[] {
  const values = new Set<number>([0, 1, 11, 12, 17, 18, 59, 60, 150]);
  for (const range of ranges) {
    for (const boundary of [range.gt, range.gte, range.lt, range.lte]) {
      if (boundary === undefined) continue;
      for (const value of [Math.floor(boundary) - 1, Math.floor(boundary), Math.ceil(boundary), Math.ceil(boundary) + 1]) {
        if (value >= 0 && value <= 150) values.add(value);
      }
    }
  }
  return [...values].sort((a, b) => a - b);
}

function vitalCandidates(constraints: Constraints): Array<{ values: Vitals; data: { temp: number; spo2: number; systolic: number; diastolic: number } }> {
  const defaults = { temp: 36.8, spo2: 98, systolic: 120, diastolic: 80 };
  const domains: Record<Exclude<VitalName, "glucose">, { min: number; max: number; step: number; defaults: number[] }> = {
    temp: { min: 35, max: 37.9, step: 0.1, defaults: [35, 36, 36.1, 37.2, 37.3, 37.9] },
    spo2: { min: 90, max: 100, step: 1, defaults: [90, 94, 95, 100] },
    systolic: { min: 90, max: 180, step: 1, defaults: [90, 99, 100, 120, 121, 139, 140, 180] },
    diastolic: { min: 60, max: 120, step: 1, defaults: [60, 64, 65, 80, 81, 89, 90, 120] },
  };
  const referenced = [...constraints.vitals.keys()].filter(
    (name): name is keyof typeof domains => name !== "glucose",
  );
  const valueSets = referenced.map(name => ({
    name,
    values: numericCandidates(
      constraints.vitals.get(name) ?? [],
      domains[name].min,
      domains[name].max,
      domains[name].step,
      domains[name].defaults,
    ),
  }));
  const results: Array<{ values: Vitals; data: typeof defaults }> = [];
  const current: typeof defaults = { ...defaults };

  const append = (index: number) => {
    if (index >= valueSets.length) {
      results.push({
        values: { ...current },
        data: { ...current },
      });
      return;
    }
    const { name, values } = valueSets[index];
    for (const value of values) {
      current[name] = value;
      append(index + 1);
    }
    current[name] = defaults[name];
  };
  append(0);
  return results;
}

function selectedText(
  question: Complaint["questions"][number],
  answers: RawAnswers,
): string {
  const value = answers[question.id];
  if (value === undefined) return "";
  if (question.type === "count") {
    return `${question.short}: ${value} ${question.unit}`;
  }
  const selectedIds = Array.isArray(value) ? value : [value];
  return selectedIds
    .map(id => question.options.find(option => option.id === id)?.label ?? id)
    .join(", ");
}

function actualVitalLevels(readings: Candidate["vitals"]): VitalLevel[] {
  const spo2 = readings.spo2 ?? 98;
  const heartRate = 72;
  const systolic = readings.systolic ?? 120;
  const diastolic = readings.diastolic ?? 80;
  const temperature = readings.temp ?? 36.8;
  const spo2Level: VitalLevel = spo2 < 90 ? "EMERGENCY" : spo2 < 95 ? "URGENT" : "REGULAR";
  const heartRateLevel: VitalLevel = heartRate < 50 || heartRate > 120
    ? "EMERGENCY"
    : heartRate < 60 || heartRate > 100 ? "URGENT" : "REGULAR";
  const bpLevel: VitalLevel = systolic < 90 || systolic > 180 || diastolic < 60 || diastolic > 120
    ? "EMERGENCY"
    : systolic >= 100 && systolic <= 120 && diastolic >= 65 && diastolic <= 80
      ? "REGULAR"
      : "URGENT";
  const tempLevel: VitalLevel = temperature < 35 || temperature >= 38
    ? "EMERGENCY"
    : temperature < 36.1 || temperature >= 37.3 ? "URGENT" : "REGULAR";
  return [
    getHighestQueueLevel([spo2Level, heartRateLevel], "REGULAR"),
    bpLevel,
    tempLevel,
  ];
}

function buildCandidate(
  complaint: Complaint,
  category: string,
  rawAnswers: RawAnswers,
  pain: number | null,
  age: number,
  vitals: Candidate["vitals"],
): Candidate {
  const answers: Answers = Object.fromEntries(
    complaint.questions.map(question => [
      question.id,
      question.type === "count" ? Number(rawAnswers[question.id]) : rawAnswers[question.id],
    ]),
  ) as Answers;
  const triage = evaluateTriage(
    complaint,
    answers,
    pain,
    vitals,
    age,
  );
  const vitalLevels = actualVitalLevels(vitals);
  const queue = getQueueClassification({
    complaintLevel: triage.level,
    vitalLevels,
    age,
    isPWD: false,
    isPregnant: true,
  });
  const questionDetails = complaint.questions
    .map(question => ({
      id: question.id,
      label: question.type === "count" ? question.short : question.text,
      value: selectedText(question, rawAnswers),
    }))
    .filter(detail => detail.value !== "");
  const painInfo = PAIN_SCALE.find(item => item.value === pain);
  const duration = questionDetails
    .filter(detail => detail.id === "dur")
    .map(detail => detail.value)
    .join("; ");
  const location = questionDetails
    .filter(detail => detail.id === "loc")
    .map(detail => detail.value)
    .join("; ");
  const severity = (
    painInfo?.label
    || questionDetails
      .filter(detail => detail.id === "severity")
      .map(detail => detail.value)
      .join("; ")
    || "N/A"
  ).slice(0, 40);
  const detailQuestions = questionDetails
    .filter(detail => detail.id !== "dur" && detail.id !== "loc" && detail.id !== "severity")
    .map(({ label, value }) => ({ label, value }));
  const clinicalReasons = triage.reasons.join("; ");
  const rawRationale = `Final level reason: ${queue.reason}; ${clinicalReasons}`;
  const allDetails = [
    ...detailQuestions,
    { label: "Triage rationale", value: rawRationale },
  ];
  const rawComplaint = {
    complaint: complaint.label.slice(0, 180),
    ...(duration.trim() ? { duration: duration.trim() } : {}),
    ...(severity.trim() ? { severity: severity.trim() } : {}),
    ...(location.trim() ? { location: location.trim() } : {}),
    details: allDetails,
  };
  const rawRecordLength = JSON.stringify({
    ticketCode: `${category}-U-001`,
    name: "A".repeat(160),
    age,
    ageDisplay: `${age} ${age === 1 ? "year" : "years"}`,
    ageGroup: getPatientAgeGroup(age),
    sex: "F",
    contactNumber: "9".repeat(20),
    chiefComplaints: [rawComplaint],
    vitals,
    category: queue.level,
    clinic: category,
    status: "waiting",
    queueNumber: 1,
    completedAt: null,
  }).length;
  const clinic = CATEGORIES.find(item => item.label === category)?.clinic;
  if (!clinic) throw new Error(`Unknown clinic category ${category}.`);

  return {
    input: {
      clinic,
      name: "A".repeat(160),
      age,
      ageDisplay: `${age} ${age === 1 ? "year" : "years"}`,
      ageGroup: getPatientAgeGroup(age),
      sex: "F",
      contactNumber: "9".repeat(20),
      complaint: {
        complaint: complaint.label.slice(0, 180),
        duration,
        severity,
        location,
        details: [
          ...detailQuestions,
          { label: "Triage rationale", value: clinicalReasons },
        ],
      },
      vitals: {
        bp: `${vitals.systolic ?? 120}/${vitals.diastolic ?? 80}`,
        hr: 72,
        temp: vitals.temp ?? 36.8,
        spo2: vitals.spo2 ?? 98,
      },
      category: queue.level,
      triageReason: queue.reason,
    },
    answers: rawAnswers,
    pain,
    age,
    vitals,
    rawRationale,
    rawRecordLength,
    signature: JSON.stringify({ answers: rawAnswers, pain, age, vitals }),
  };
}

function findLongestCandidates(complaint: Complaint, category: string): Candidate[] {
  const constraints = complaintConstraints(complaint);
  const choices = answerChoices(complaint, constraints);
  const pains = complaint.pain ? [1, 2, 3, 4, 5] : [null];
  const ages = ageCandidates(constraints.ages);
  const vitalOptions = vitalCandidates(constraints);
  let longestRecord: Candidate | undefined;
  let longestRationale: Candidate | undefined;

  for (const rawAnswers of enumerateAnswers(choices)) {
    for (const pain of pains) {
      for (const age of ages) {
        for (const vital of vitalOptions) {
          const candidate = buildCandidate(
            complaint,
            category,
            rawAnswers,
            pain,
            age,
            vital.values,
          );
          if (!longestRecord || candidate.rawRecordLength > longestRecord.rawRecordLength) {
            longestRecord = candidate;
          }
          if (
            !longestRationale
            || candidate.rawRationale.length > longestRationale.rawRationale.length
            || (
              candidate.rawRationale.length === longestRationale.rawRationale.length
              && candidate.rawRecordLength > longestRationale.rawRecordLength
            )
          ) {
            longestRationale = candidate;
          }
        }
      }
    }
  }

  if (!longestRecord || !longestRationale) {
    throw new Error(`No answer combinations generated for ${complaint.id}.`);
  }
  return longestRecord.signature === longestRationale.signature
    ? [longestRecord]
    : [longestRecord, longestRationale];
}

async function main(): Promise<void> {
  const cases: Array<{ complaint: Complaint; category: string; candidate: Candidate; kind: string }> = [];
  for (const category of CATEGORIES) {
    for (const complaint of category.complaints) {
      const candidates = findLongestCandidates(complaint, category.label);
      candidates.forEach((candidate, index) => cases.push({
        complaint,
        category: category.label,
        candidate,
        kind: candidates.length === 1 ? "longest record/rationale" : index === 0 ? "longest record" : "longest rationale",
      }));
    }
  }

  const originalInfo = console.info;
  const captured: CapturedPatientWrite[] = [];
  console.info = (...args: unknown[]) => {
    if (args[0] === "[BICA] Firestore queue write (name/contact omitted):") {
      captured.push(args[1] as CapturedPatientWrite);
      return;
    }
    originalInfo(...args);
  };

  const results: Array<Record<string, unknown>> = [];
  try {
    for (const testCase of cases) {
      let saveError = "";
      try {
        await createQueuePatient(testCase.candidate.input);
      } catch (error) {
        saveError = error instanceof Error ? error.message : String(error);
      }
      const write = captured[captured.length - 1];
      const patient = write?.patient;
      const chiefComplaint = patient?.chiefComplaints as Array<{
        details?: Array<{ label: string; value: string }>;
      }> | undefined;
      const details = chiefComplaint?.[0]?.details ?? [];
      const rationale = details.find(detail => detail.label === "Triage rationale")?.value ?? "";
      results.push({
        complaintId: testCase.complaint.id,
        complaint: testCase.complaint.label,
        candidate: testCase.kind,
        category: testCase.candidate.input.category,
        triageReason: testCase.candidate.input.triageReason,
        clinicalReasonLength: testCase.candidate.rawRationale.length,
        storedRationaleLength: rationale.length,
        detailCount: details.length,
        largestDetailValue: Math.max(0, ...details.map(detail => detail.value.length)),
        rationaleTruncated: rationale.length < testCase.candidate.rawRationale.length,
        emulatorWrite: saveError ? `FAIL: ${saveError}` : "PASS",
      });
    }
  } finally {
    console.info = originalInfo;
  }

  const overlongReasons = results.filter(result => result.rationaleTruncated);
  const overlongValues = results.filter(result => Number(result.largestDetailValue) > 300);
  const tooManyDetails = results.filter(result => Number(result.detailCount) > 10);
  const failedWrites = results.filter(result => String(result.emulatorWrite).startsWith("FAIL:"));
  const expressionLimitFailures = failedWrites.filter(result => /1000|expression/i.test(String(result.emulatorWrite)));
  console.log(JSON.stringify({
    emulatorHost,
    complaintCount: CATEGORIES.reduce((sum, category) => sum + category.complaints.length, 0),
    generatedRecordCases: cases.length,
    rationaleTruncations: overlongReasons,
    detailValueLimitViolations: overlongValues,
    detailCountLimitViolations: tooManyDetails,
    emulatorWriteFailures: failedWrites,
    expressionLimitFailures,
    testedRecords: results,
  }, null, 2));
  if (failedWrites.length || overlongValues.length || tooManyDetails.length) {
    process.exitCode = 1;
  }
}

void main();
