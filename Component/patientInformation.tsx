
'use client';

import React, { useState } from "react";
import KioskHeader from "@/Component/kioskHeader";
import type { KioskLanguage } from "@/lib/kioskLanguage";
import { getPatientAgeGroup, type PatientAgeGroup } from "@/lib/patientDemographics";

export interface PatientInfoValues {
  lastName: string;
  firstName: string;
  middleName: string;
  pwdStatus: string;
  pregnant: boolean;
  birthdate: string;
  age: string;
  ageDisplay: string;
  ageGroup: PatientAgeGroup | "";
  gender: string;
  contactNumber: string;
  address: string;
  birthplace: string;
  religion: string;
  civilStatus: string;
  appointmentStatus: string;
}

interface PatientInformationProps {
  language: KioskLanguage;
  onLogout?: () => void;
  onProceed?: (values: PatientInfoValues) => void;
  onNavigateStep?: (step: number) => void;
  initialValues?: Partial<PatientInfoValues>;
}



const toUppercase = (value: string) => value.toUpperCase();

const sanitizeName = (value: string) =>
  value.replace(/[^a-zA-ZÀ-ÿ\s'-]/g, "").toUpperCase();

const sanitizeText = (value: string) =>
  value.replace(/[^a-zA-ZÀ-ÿ0-9\s.,'-]/g, "").toUpperCase();



const defaultValues: PatientInfoValues = {
  lastName: "",
  firstName: "",
  middleName: "",
  pwdStatus: "Not PWD",
  pregnant: false,
  birthdate: "",
  age: "",
  ageDisplay: "",
  ageGroup: "",
  gender: "",
  contactNumber: "",
  address: "",
  birthplace: "",
  religion: "",
  civilStatus: "",
  appointmentStatus: "Without appointment",
};

const inputClass =
  "w-full min-w-0 rounded-lg border border-stone-300 bg-orange-50 px-3 py-3 text-base text-cyan-950 focus:outline-none focus:ring-2 focus:ring-yellow-400";

const labelClass = "mb-1 block text-sm font-semibold text-white sm:text-base";

function calculateAge(birthdate: string): string {
  if (!birthdate) return "";

  const birth = new Date(`${birthdate}T00:00:00`);
  const today = new Date();

  if (Number.isNaN(birth.getTime()) || birth > today) return "";

  let age = today.getFullYear() - birth.getFullYear();

  const beforeBirthday =
    today.getMonth() < birth.getMonth() ||
    (today.getMonth() === birth.getMonth() &&
      today.getDate() < birth.getDate());

  if (beforeBirthday) age--;

  return age >= 0 && age <= 150 ? String(age) : "";
}

export default function PatientInformation({
  language,
  onLogout,
  onProceed,
  onNavigateStep,
  initialValues,
}: PatientInformationProps) {
  const [values, setValues] = useState<PatientInfoValues>(() => ({
    ...defaultValues,
    ...initialValues,
  }));

  const [error, setError] = useState("");

  function updateField<K extends keyof PatientInfoValues>(
    field: K,
    value: PatientInfoValues[K]
  ) {
    setValues((previous) => ({
      ...previous,
      [field]: value,
    }));
    setError("");
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const lastName = values.lastName.trim();
    const firstName = values.firstName.trim();

    if (!lastName || !firstName) {
      setError(language === "en" ? "Please enter the patient's first and last name." : "Palihog isulod ang ngalan ug apelyido sa pasyente.");
      return;
    }

    if (!values.birthdate) {
      setError(language === "en" ? "Please enter the patient's birthdate." : "Palihog isulod ang petsa sa pagkatawo sa pasyente.");
      return;
    }

    const age = calculateAge(values.birthdate);

    if (age === "") {
      setError(language === "en" ? "Please enter a valid birthdate that is not in the future." : "Palihog isulod ang hustong petsa sa pagkatawo nga dili pa moabot.");
      return;
    }

    if (!values.gender) {
      setError(language === "en" ? "Please select the patient's sex." : "Palihog pilia ang sekso sa pasyente.");
      return;
    }

    const submittedValues: PatientInfoValues = {
      ...values,
      lastName,
      firstName,
      middleName: values.middleName.trim(),
      address: values.address.trim(),
      birthplace: values.birthplace.trim(),
      religion: values.religion.trim(),
      pregnant: values.gender === "FEMALE" && values.pregnant,
      age,
      ageDisplay: `${age} ${age === "1" ? "year" : "years"}`,
      ageGroup: getPatientAgeGroup(Number(age)),
    };

    // Pass validated values to the parent component.
    onProceed?.(submittedValues);
  }

  return (
    <div className="flex min-h-screen flex-col bg-cyan-950 font-sans">
      <KioskHeader
        language={language}
        activeStep={5}
        onNavigateStep={onNavigateStep}
        onLogout={onLogout}
      />

      <main className="flex flex-1 flex-col items-center gap-6 px-4 py-8 sm:px-8">
        <header className="text-center">
          <h1 className="text-3xl font-bold text-white sm:text-5xl">
            {language === "en" ? "Patient Registration" : "Pagparehistro sa Pasyente"}
          </h1>
          <p className="mt-2 text-lg text-cyan-100 sm:text-xl">
            {language === "en" ? "Complete the remaining details after vital signs." : "Kompletoha ang nahibiling detalye human sa pagsukod sa vital signs."}
          </p>
        </header>

        <form
          onSubmit={handleSubmit}
          autoComplete="off"
          className="w-full max-w-6xl space-y-6 rounded-2xl border border-cyan-700 bg-cyan-900 p-5 shadow-xl sm:p-8"
        >
          {/* Personal information */}
          <section>
            <h2 className="mb-4 border-b border-cyan-700 pb-2 text-xl font-bold text-yellow-300">
              {language === "en" ? "Personal Information" : "Personal nga Impormasyon"}
            </h2>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className={labelClass} htmlFor="bica-kiosk-patient-4c91-last">
                  {language === "en" ? "Last Name *" : "Apelyido *"}
                </label>
                <input
                  id="bica-kiosk-patient-4c91-last"
                  name="bicaKioskPatient4c91Last"
                  required
                  autoComplete="new-password"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  maxLength={100}
                  value={values.lastName}
                  onChange={(e) => updateField("lastName", sanitizeName(e.target.value))}
                  className={inputClass}
                  placeholder={language === "en" ? "e.g. Gica" : "pananglitan: Gica"}
                />
              </div>

              <div>
                <label className={labelClass} htmlFor="bica-kiosk-patient-4c91-first">
                  {language === "en" ? "First Name *" : "Ngalan *"}
                </label>
                <input
                  id="bica-kiosk-patient-4c91-first"
                  name="bicaKioskPatient4c91First"
                  required
                  autoComplete="new-password"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  maxLength={100}
                  value={values.firstName}
                  onChange={(e) =>
                    updateField("firstName", sanitizeName(e.target.value))
                  }
                  className={inputClass}
                  placeholder={language === "en" ? "e.g. Hanna Mae" : "pananglitan: Hanna Mae"}
                />
              </div>


              <div>
                <label className={labelClass} htmlFor="bica-kiosk-patient-4c91-middle">
                  {language === "en" ? "Middle Name" : "Tunga nga Ngalan"}
                </label>
                <input
                  id="bica-kiosk-patient-4c91-middle"
                  name="bicaKioskPatient4c91Middle"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  maxLength={100}
                  value={values.middleName}
                  onChange={(e) =>
                    updateField("middleName", sanitizeName(e.target.value))
                  }
                  className={inputClass}
                  placeholder={language === "en" ? "Optional" : "Opsyonal"}
                />
              </div>

              <div>
                <label className={labelClass} htmlFor="pwdStatus">
                  {language === "en" ? "PWD Status" : "Kahimtang sa PWD"}
                </label>

                <div className="mt-2 flex flex-wrap gap-4">
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="pwdStatus"
                      value="Not PWD"
                      checked={values.pwdStatus === "Not PWD"}
                      onChange={(e) => updateField("pwdStatus", e.target.value)}
                      className="h-4 w-4 accent-cyan-600"
                    />
                    <span>{language === "en" ? "NOT PWD" : "DILI PWD"}</span>
                  </label>

                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="pwdStatus"
                      value="Yes, PWD"
                      checked={values.pwdStatus === "Yes, PWD"}
                      onChange={(e) => updateField("pwdStatus", e.target.value)}
                      className="h-4 w-4 accent-cyan-600"
                    />
                    <span>{language === "en" ? "YES, PWD" : "OO, PWD"}</span>
                  </label>
                </div>
              </div>

            </div>
          </section>

          {/* Birthdate and demographic information */}
          <section>
            <h2 className="mb-4 border-b border-cyan-700 pb-2 text-xl font-bold text-yellow-300">
              {language === "en" ? "Demographic Information" : "Impormasyon sa Demograpiya"}
            </h2>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className={labelClass} htmlFor="birthdate">
                  {language === "en" ? "Birthdate *" : "Petsa sa Pagkatawo *"}
                </label>
                <input
                  id="birthdate"
                  name="birthdate"
                  type="date"
                  required
                  autoComplete="off"
                  max={new Date().toLocaleDateString("en-CA")}
                  value={values.birthdate}
                  onChange={(e) => {
                    const birthdate = e.target.value;
                    setValues((previous) => ({
                      ...previous,
                      birthdate,
                      age: calculateAge(birthdate),
                    }));
                    setError("");
                  }}
                  className={inputClass}
                />
              </div>

              <div>
                <label className={labelClass} htmlFor="age">
                  {language === "en" ? "Age" : "Edad"}
                </label>
                <input
                  id="age"
                  name="age"
                  type="number"
                  autoComplete="off"
                  readOnly
                  value={values.age}
                  className={`${inputClass} cursor-not-allowed bg-stone-200`}
                  placeholder={language === "en" ? "Auto-calculated" : "Awtomatikong kalkulado"}
                />
              </div>

              <div>
                <label className={labelClass} htmlFor="gender">
                  {language === "en" ? "Sex *" : "Sekso *"}
                </label>
                <select
                  id="gender"
                  name="gender"
                  required
                  value={values.gender}
                  onChange={(e) => {
                    const gender = e.target.value.toUpperCase();
                    setValues(previous => ({
                      ...previous,
                      gender,
                      pregnant: gender === "FEMALE" && previous.pregnant,
                    }));
                    setError("");
                  }}
                  className={inputClass}
                >
                  <option value="">{language === "en" ? "SELECT SEX" : "PILIA ANG SEKSO"}</option>
                  <option value="MALE">{language === "en" ? "MALE" : "LALAKI"}</option>
                  <option value="FEMALE">{language === "en" ? "FEMALE" : "BABAYE"}</option>
                </select>
              </div>

              {values.gender === "FEMALE" && (
                <div>
                  <label className={labelClass} htmlFor="pregnant">
                    {language === "en" ? "Currently Pregnant?" : "Nagmabdos karon?"}
                  </label>
                  <div className="mt-2 flex flex-wrap gap-4">
                    <label className="flex items-center gap-2">
                      <input
                        id="pregnant-no"
                        type="radio"
                        name="pregnant"
                        checked={!values.pregnant}
                        onChange={() => updateField("pregnant", false)}
                        className="h-4 w-4 accent-cyan-600"
                      />
                      <span>{language === "en" ? "NO" : "DILI"}</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        id="pregnant-yes"
                        type="radio"
                        name="pregnant"
                        checked={values.pregnant}
                        onChange={() => updateField("pregnant", true)}
                        className="h-4 w-4 accent-cyan-600"
                      />
                      <span>{language === "en" ? "YES" : "OO"}</span>
                    </label>
                  </div>
                </div>
              )}

              <div>
                <label className={labelClass} htmlFor="civilStatus">
                  {language === "en" ? "Civil Status" : "Kahimtang sa Kaminyoon"}
                </label>
                <select
                  id="civilStatus"
                  name="civilStatus"
                  value={values.civilStatus}
                  onChange={(e) =>
                    updateField("civilStatus", e.target.value.toUpperCase())
                  }
                  className={inputClass}
                >
                  <option value="">{language === "en" ? "SELECT STATUS" : "PILIA ANG KAHIMTANG"}</option>
                  <option value="SINGLE">{language === "en" ? "SINGLE" : "ULITAWO / DALAGA"}</option>
                  <option value="MARRIED">{language === "en" ? "MARRIED" : "MINYO"}</option>
                  <option value="WIDOWED">{language === "en" ? "WIDOWED" : "BALO"}</option>
                  <option value="SEPARATED">{language === "en" ? "SEPARATED" : "BULAG NA"}</option>
                  <option value="DIVORCED">{language === "en" ? "DIVORCED" : "DIBORSYADO"}</option>
                </select>
              </div>
            </div>
          </section>

          {/* Additional information */}
          <section>
            <h2 className="mb-4 border-b border-cyan-700 pb-2 text-xl font-bold text-yellow-300">
              {language === "en" ? "Additional Information" : "Dugang nga Impormasyon"}
            </h2>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label className={labelClass} htmlFor="birthplace">
                  {language === "en" ? "Birthplace" : "Dapit nga Natawhan"}
                </label>
                <input
                  id="bica-kiosk-patient-4c91-birthplace"
                  name="bicaKioskPatient4c91Birthplace"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  maxLength={200}
                  value={values.birthplace}
                  onChange={(e) =>
                    updateField("birthplace", sanitizeText(e.target.value))
                  }
                  className={inputClass}
                  placeholder={language === "en" ? "e.g. Cagayan de Oro" : "pananglitan: Cagayan de Oro"}
                />
              </div>

              <div>
                <label className={labelClass} htmlFor="religion">
                  {language === "en" ? "Religion" : "Relihiyon"}
                </label>
                <input
                  id="bica-kiosk-patient-4c91-religion"
                  name="bicaKioskPatient4c91Religion"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  maxLength={100}
                  value={values.religion}
                  onChange={(e) =>
                    updateField("religion", sanitizeName(e.target.value))
                  }
                  className={inputClass}
                  placeholder={language === "en" ? "Optional" : "Opsyonal"}
                />
              </div>

              <div>
                <label className={labelClass} htmlFor="appointmentStatus">
                  {language === "en" ? "Appointment Status" : "Kahimtang sa Appointment"}
                </label>

                <div className="mt-2 flex flex-wrap gap-4">
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="appointmentStatus"
                      value="Without appointment"
                      checked={values.appointmentStatus === "Without appointment"}
                      onChange={(e) =>
                        updateField("appointmentStatus", e.target.value)
                      }
                      className="h-4 w-4 accent-cyan-600"
                    />
                    <span>{language === "en" ? "WITHOUT APPOINTMENT" : "WALAY APPOINTMENT"}</span>
                  </label>

                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="appointmentStatus"
                      value="With appointment"
                      checked={values.appointmentStatus === "With appointment"}
                      onChange={(e) =>
                        updateField("appointmentStatus", e.target.value)
                      }
                      className="h-4 w-4 accent-cyan-600"
                    />
                    <span>{language === "en" ? "WITH APPOINTMENT" : "NAAY APPOINTMENT"}</span>
                  </label>
                </div>
              </div>

              <div className="sm:col-span-2 lg:col-span-3">
                <label className={labelClass} htmlFor="address">
                  {language === "en" ? "Complete Address" : "Kompletong Address"}
                </label>
                <textarea
                  id="bica-kiosk-patient-4c91-address"
                  name="bicaKioskPatient4c91Address"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  maxLength={500}
                  rows={2}
                  value={values.address}
                  onChange={(e) =>
                    updateField("address", sanitizeText(e.target.value))
                  }
                  className={inputClass}
                  placeholder={language === "en" ? "House No., Street, Barangay, City, Province" : "Numero sa balay, kalye, barangay, siyudad, probinsya"}
                />
              </div>
            </div>
          </section>


          {error && (
            <p
              role="alert"
              aria-live="polite"
              className="rounded-lg border border-red-300 bg-red-950 p-3 font-semibold text-red-100"
            >
              {error}
            </p>
          )}

          <div className="flex flex-wrap justify-center gap-3 border-t border-cyan-700 pt-5">
            {/* TEMP_TEST_AUTOFILL: Populate the full registration state without submitting. */}
            <button
              type="button"
              onClick={() => {
                const birthdate = "2000-01-15";
                const age = calculateAge(birthdate);
                setValues(previous => ({
                  ...previous,
                  lastName: "PATIENT",
                  firstName: "TEST",
                  middleName: "M",
                  pwdStatus: "Not PWD",
                  pregnant: false,
                  birthdate,
                  age,
                  ageDisplay: `${age} years`,
                  ageGroup: getPatientAgeGroup(Number(age)),
                  gender: "MALE",
                  contactNumber: "09171234567",
                  address: "123 TEST STREET",
                  birthplace: "TEST CITY",
                  religion: "N/A",
                  civilStatus: "SINGLE",
                  appointmentStatus: "Without appointment",
                }));
                setError("");
              }}
              className="rounded-xl border-2 border-amber-300 px-6 py-4 text-base font-bold text-amber-100 transition hover:bg-amber-400/10"
            >
              Fill Test (Full)
            </button>
            <button
              type="submit"
              className="w-full rounded-xl bg-yellow-300 px-10 py-4 text-xl font-extrabold text-cyan-950 transition-colors hover:bg-yellow-200 active:scale-[0.99] sm:w-auto"
            >
              {language === "en" ? "Proceed →" : "Padayon →"}
            </button>
          </div>

          <p className="text-center text-xs text-cyan-200/70">
            {language === "en" ? "* Required fields" : "* Kinahanglan pun-on"}
          </p>
        </form>
      </main>
    </div>
  );
}
