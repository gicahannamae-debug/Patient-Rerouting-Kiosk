import type { Complaint, Option, Question } from "./types";

function hasValidDemographics(age: number | undefined, sex: string | undefined): boolean {
  return typeof age === "number" && Number.isInteger(age) && age >= 0 && age <= 150 &&
    (sex === "MALE" || sex === "FEMALE");
}

function isUnderOneMonth(birthdate: string): boolean | null {
  const birth = new Date(`${birthdate}T00:00:00`);
  if (Number.isNaN(birth.getTime()) || birth > new Date()) return null;

  const nextMonth = new Date(birth.getFullYear(), birth.getMonth() + 1, 1);
  const lastDayOfNextMonth = new Date(nextMonth.getFullYear(), nextMonth.getMonth() + 1, 0).getDate();
  nextMonth.setDate(Math.min(birth.getDate(), lastDayOfNextMonth));

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return today < nextMonth;
}

export function getVisibleComplaints(
  complaints: Complaint[],
  age: number | undefined,
  sex: string | undefined,
  birthdate?: string,
): Complaint[] {
  if (age === undefined || !hasValidDemographics(age, sex)) return complaints;

  return complaints.filter((complaint) => {
    if (complaint.id === "CC_PED_NEWBORN") {
      if (age !== 0) return false;
      return !birthdate || isUnderOneMonth(birthdate) !== false;
    }

    if (complaint.id === "CC_OB_MENOPAUSE") {
      return sex === "FEMALE" && age >= 19;
    }

    if (complaint.id === "CC_GS_SCROTAL") {
      return sex === "MALE";
    }

    return true;
  });
}

export function getVisibleQuestionOptions(
  complaintId: string,
  question: Question,
  age: number | undefined,
  sex: string | undefined,
): Option[] {
  if (
    question.type !== "count" &&
    complaintId === "CC_GS_VOIDING" &&
    question.id === "pattern" &&
    hasValidDemographics(age, sex) &&
    sex === "FEMALE"
  ) {
    return question.options.filter((option) => option.id !== "ejac");
  }

  return question.type === "count" ? [] : question.options;
}
