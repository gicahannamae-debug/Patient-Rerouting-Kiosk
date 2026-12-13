export type PatientCareArea = "pediatrics" | "women" | "adult" | "surgery";

export function getAllowedPatientCareAreas(
  age: unknown,
  sex: unknown,
): ReadonlySet<PatientCareArea> | null {
  if (
    typeof age !== "number" ||
    !Number.isInteger(age) ||
    age < 0 ||
    age > 150 ||
    (sex !== "MALE" && sex !== "FEMALE")
  ) {
    return null;
  }

  if (age <= 18) {
    return new Set<PatientCareArea>(
      sex === "FEMALE"
        ? ["pediatrics", "women", "adult", "surgery"]
        : ["pediatrics", "adult", "surgery"],
    );
  }

  return new Set<PatientCareArea>(
    sex === "FEMALE" ? ["women", "adult", "surgery"] : ["adult", "surgery"],
  );
}
