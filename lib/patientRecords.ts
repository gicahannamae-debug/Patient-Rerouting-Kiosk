import {
  Timestamp,
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  where,
  writeBatch,
  type DocumentData,
  type Unsubscribe,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import type { ClinicOption } from "@/Component/primaryClinics";
import type { PatientAgeGroup } from "@/lib/patientDemographics";
import type { QueueLevelReason } from "@/lib/triage/queueLevels";

export type ClinicCode = "SUR" | "PED" | "OBG" | "IM" | "ER";
export type PatientCategory = "EMERGENCY" | "URGENT" | "PRIORITY" | "REGULAR";
export type PatientStatus =
  | "waiting"
  | "serving"
  | "done"
  | "cancelled";

export interface PatientVitals {
  bp: string | null;
  hr: number | null;
  temp: number | null;
  spo2: number | null;
}

export interface PatientComplaint {
  complaint: string;
  duration: string;
  severity: string | number;
  location: string;
  details?: { label: string; value: string }[];
}

export interface QueuePatient {
  id: string;
  ticketCode: string;
  name: string;
  age: number;
  ageDisplay: string;
  ageGroup: PatientAgeGroup;
  sex: "M" | "F";
  contactNumber: string;
  chiefComplaints: PatientComplaint[];
  vitals: PatientVitals;
  emergencySource?: "RED_FLAG";
  category: PatientCategory;
  clinic: ClinicCode;
  status: PatientStatus;
  queueNumber: number;
  arrivedAt: string;
  completedAt?: string;
}

export interface NewQueuePatient {
  clinic: ClinicOption | "Emergency Dept.";
  name: string;
  age: number;
  ageDisplay: string;
  ageGroup: PatientAgeGroup;
  sex: "M" | "F";
  contactNumber: string;
  complaint: PatientComplaint;
  vitals: PatientVitals;
  emergencySource?: "RED_FLAG";
  category: PatientCategory;
  triageReason: QueueLevelReason;
}

export interface CreatedQueueTicket {
  id: string;
  ticketCode: string;
  queueNumber: number;
  arrivedAt: string;
}

const CLINIC_CODES: Record<ClinicOption, ClinicCode> = {
  "General Surgery": "SUR",
  "Internal Medicine": "IM",
  "OB-GYNE": "OBG",
  Pediatrics: "PED",
};
const EMERGENCY_CLINIC_CODE: ClinicCode = "ER";

const VALID_CLINICS: ClinicCode[] = ["SUR", "PED", "OBG", "IM", "ER"];
const VALID_CATEGORIES: PatientCategory[] = ["EMERGENCY", "URGENT", "PRIORITY", "REGULAR"];
const VALID_STATUSES: PatientStatus[] = [
  "waiting",
  "serving",
  "done",
  "cancelled",
];
const VALID_AGE_GROUPS: PatientAgeGroup[] = ["INFANT", "CHILD", "ADOLESCENT", "ADULT", "SENIOR"];

function isPatientAgeGroup(value: unknown): value is PatientAgeGroup {
  return typeof value === "string" && VALID_AGE_GROUPS.some(group => group === value);
}

function readTimestamp(value: unknown, fieldName: string): string {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  throw new Error(`Invalid patient record: ${fieldName} must be a Firestore timestamp.`);
}

function readOptionalTimestamp(value: unknown, fieldName: string): string | undefined {
  if (value === null || value === undefined) return undefined;
  return readTimestamp(value, fieldName);
}

function readNullableNumber(value: unknown, fieldName: string): number | null {
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new Error(`Invalid patient record: ${fieldName} must be a number or null.`);
}

export function parseQueuePatient(id: string, data: DocumentData): QueuePatient {
  if (
    typeof data.ticketCode !== "string" ||
    typeof data.name !== "string" ||
    typeof data.age !== "number" ||
    !Number.isInteger(data.age) ||
    data.age < 0 ||
    data.age > 150 ||
    (data.ageDisplay !== undefined && typeof data.ageDisplay !== "string") ||
    (data.ageGroup !== undefined && !isPatientAgeGroup(data.ageGroup)) ||
    (data.contactNumber !== undefined && typeof data.contactNumber !== "string") ||
    (data.sex !== "M" && data.sex !== "F") ||
    !VALID_CLINICS.includes(data.clinic) ||
    typeof data.category !== "string" ||
    !VALID_CATEGORIES.includes(data.category as PatientCategory) ||
   !VALID_STATUSES.includes(data.status as PatientStatus) ||
    typeof data.queueNumber !== "number" ||
    (data.emergencySource !== undefined && data.emergencySource !== "RED_FLAG") ||
    !Array.isArray(data.chiefComplaints) ||
    !data.vitals ||
    typeof data.vitals !== "object"
  ) {
    throw new Error(`Invalid patient record: ${id} has an unexpected data shape.`);
  }

  const chiefComplaints = data.chiefComplaints.map((complaint: unknown) => {
    if (typeof complaint !== "object" || complaint === null) {
      throw new Error(`Invalid patient record: ${id} contains an invalid complaint.`);
    }
    const complaintRecord = complaint as Record<string, unknown>;
    const complaintText = complaintRecord.complaint;
    const duration = complaintRecord.duration;
    const severity = complaintRecord.severity;
    const location = complaintRecord.location;
    const details = complaintRecord.details;

    if (
      typeof complaintText !== "string" ||
      (duration !== undefined && typeof duration !== "string") ||
      (severity !== undefined && typeof severity !== "string" && typeof severity !== "number") ||
      (location !== undefined && typeof location !== "string") ||
      (details !== undefined &&
        (!Array.isArray(details) ||
          details.some((detail: unknown) =>
            typeof detail !== "object" ||
            detail === null ||
            !("label" in detail) ||
            !("value" in detail) ||
            typeof detail.label !== "string" ||
            typeof detail.value !== "string"
          )))
    ) {
      throw new Error(`Invalid patient record: ${id} contains an invalid complaint.`);
    }
    return {
      complaint: complaintText,
      duration: typeof duration === "string" ? duration : "",
      severity: typeof severity === "string" || typeof severity === "number" ? severity : "",
      location: typeof location === "string" ? location : "",
      details: Array.isArray(details) ? details : [],
    };
  });

  if (typeof data.vitals.bp !== "string" && data.vitals.bp !== null) {
    throw new Error(`Invalid patient record: ${id} has invalid blood pressure.`);
  }

  return {
    id,
    ticketCode: data.ticketCode,
    name: data.name,
    age: data.age,
    ageDisplay: data.ageDisplay ?? `${data.age} ${data.age === 1 ? "year" : "years"}`,
    ageGroup: data.ageGroup ?? (
      data.age === 0 ? "INFANT"
        : data.age <= 11 ? "CHILD"
          : data.age <= 17 ? "ADOLESCENT"
            : data.age <= 59 ? "ADULT"
              : "SENIOR"
    ),
    sex: data.sex,
    contactNumber: data.contactNumber ?? "",
    chiefComplaints,
    vitals: {
      bp: data.vitals.bp,
      hr: readNullableNumber(data.vitals.hr, "vitals.hr"),
      temp: readNullableNumber(data.vitals.temp, "vitals.temp"),
      spo2: readNullableNumber(data.vitals.spo2, "vitals.spo2"),
    },
    ...(data.emergencySource === "RED_FLAG" ? { emergencySource: "RED_FLAG" as const } : {}),
    category: data.category as PatientCategory,
    clinic: data.clinic,
    status: data.status,
    queueNumber: data.queueNumber,
    arrivedAt: readTimestamp(data.createdAt, "createdAt"),
    completedAt: readOptionalTimestamp(data.completedAt, "completedAt"),
  };
}

export async function createQueuePatient(input: NewQueuePatient): Promise<CreatedQueueTicket> {
  const clinic = input.clinic === "Emergency Dept."
    ? EMERGENCY_CLINIC_CODE
    : CLINIC_CODES[input.clinic];
  const categoryCode: Record<PatientCategory, string> = {
    EMERGENCY: "E",
    URGENT: "U",
    PRIORITY: "P",
    REGULAR: "R",
  };
  const patientRef = doc(collection(db, "patients"));
  const counterRef = doc(db, "queueCounters", clinic);
  const complaint = input.complaint;
  const details = (complaint.details ?? []).filter(
    detail => detail.label.trim().length > 0 && detail.value.trim().length > 0,
  );
  const rationale = `Final level reason: ${input.triageReason}`;
  const rationaleIndex = details.findIndex(detail => detail.label === "Triage rationale");
  if (rationaleIndex >= 0) {
    const existing = details[rationaleIndex];
    details[rationaleIndex] = {
      ...existing,
      value: `${rationale}; ${existing.value}`.slice(0, 300),
    };
  } else {
    if (details.length >= 10) {
      throw new Error("Too many complaint details to save the triage reason.");
    }
    details.push({ label: "Triage rationale", value: rationale });
  }
  const storedComplaint = {
    complaint: complaint.complaint,
    ...(complaint.duration.trim() ? { duration: complaint.duration.trim() } : {}),
    ...(String(complaint.severity).trim()
      ? { severity: String(complaint.severity).trim() }
      : {}),
    ...(complaint.location.trim() ? { location: complaint.location.trim() } : {}),
    details,
  };
  const arrivedAt = new Date();
  let ticketCode = "";
  let queueNumber = 0;

  await runTransaction(db, async transaction => {
    const counter = await transaction.get(counterRef);
    queueNumber = counter.exists() ? counter.data().current + 1 : 1;
    if (!Number.isInteger(queueNumber) || queueNumber > 999999) {
      throw new Error(`The ${input.clinic} queue has reached its daily capacity.`);
    }

    ticketCode = `${clinic}-${categoryCode[input.category]}-${String(queueNumber).padStart(3, "0")}`;
    const counterRecord = {
      clinic,
      current: queueNumber,
      lastPatientId: patientRef.id,
      updatedAt: serverTimestamp(),
    };
    const patientRecord = {
      ticketCode,
      name: input.name,
      age: input.age,
      ageDisplay: input.ageDisplay,
      ageGroup: input.ageGroup,
      sex: input.sex,
      contactNumber: input.contactNumber,
      chiefComplaints: [storedComplaint],
      vitals: input.vitals,
      ...(input.emergencySource ? { emergencySource: input.emergencySource } : {}),
      category: input.category,
      clinic,
      status: "waiting",
      queueNumber,
      createdAt: serverTimestamp(),
      completedAt: null,
    };
    const redactedPatientRecord = Object.fromEntries(
      Object.entries(patientRecord).filter(
        ([field]) => field !== "name" && field !== "contactNumber",
      ),
    );
    console.info("[BICA] Firestore queue write (name/contact omitted):", {
      patient: redactedPatientRecord,
      queueCounter: counterRecord,
    });
    transaction.set(counterRef, counterRecord);
    transaction.set(patientRef, patientRecord);
  });

  return {
    id: patientRef.id,
    ticketCode,
    queueNumber,
    arrivedAt: arrivedAt.toISOString(),
  };
}

export async function getStaffClinic(uid: string): Promise<ClinicCode> {
  const staffSnapshot = await getDoc(doc(db, "staff", uid));
  if (!staffSnapshot.exists()) {
    throw new Error("This account is not authorized for a clinic dashboard.");
  }
  const staff = staffSnapshot.data();
  if (staff.active !== true || !VALID_CLINICS.includes(staff.clinic)) {
    throw new Error("This staff account is inactive or has an invalid clinic assignment.");
  }
  return staff.clinic;
}

export function subscribeToClinicPatients(
  clinic: ClinicCode,
  onPatients: (patients: QueuePatient[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  const patientsQuery = query(
    collection(db, "patients"),
    where("clinic", "==", clinic),
  );

  return onSnapshot(
    patientsQuery,
    snapshot => {
      try {
        onPatients(
          snapshot.docs
            .map(patientDoc => parseQueuePatient(patientDoc.id, patientDoc.data()))
            .sort((a, b) => a.queueNumber - b.queueNumber),
        );
      } catch (error) {
        onError(error instanceof Error ? error : new Error("Could not read patient records."));
      }
    },
    error => onError(error),
  );
}

export async function persistPatientStatuses(previous: QueuePatient[], next: QueuePatient[]): Promise<void> {
  const oldPatients = new Map(previous.map(patient => [patient.id, patient]));
  const batch = writeBatch(db);
  let updates = 0;

  for (const patient of next) {
    const oldPatient = oldPatients.get(patient.id);
    if (!oldPatient || (oldPatient.status === patient.status && oldPatient.completedAt === patient.completedAt)) continue;
    batch.update(doc(db, "patients", patient.id), {
      status: patient.status,
      completedAt: patient.status === "done" ? serverTimestamp() : null,
    });
    updates += 1;
  }

  if (updates > 0) await batch.commit();
}
