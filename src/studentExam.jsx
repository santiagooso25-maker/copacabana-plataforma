import React, { useEffect, useMemo, useRef, useState } from "react";
import "./studentExam.css";
import { platformService } from "./services/platformService";

export const STUDENT_PACKAGE_FORMAT = "COPACABANA_STUDENT_EXAM";
export const STUDENT_PACKAGE_VERSION = 1;
const PREVIEW_STORAGE_KEY = "copacabana_student_preview_v1";
const PORTAL_SESSION_KEY = "copacabana_portal_session_v1";

export function slugifyExam(value = "examen") {
  const normalized = String(value || "examen")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70);

  return normalized || "examen";
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    if (!(blob instanceof Blob)) {
      resolve("");
      return;
    }

    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function sortQuestions(questions) {
  return [...questions].sort((a, b) => {
    const pageA = Number(a.pageNumber) || 0;
    const pageB = Number(b.pageNumber) || 0;

    if (pageA !== pageB) return pageA - pageB;

    const numberA = Number(a.questionNumber);
    const numberB = Number(b.questionNumber);

    if (Number.isFinite(numberA) && Number.isFinite(numberB)) {
      return numberA - numberB;
    }

    return String(a.questionNumber).localeCompare(
      String(b.questionNumber),
      undefined,
      { numeric: true }
    );
  });
}

export async function buildStudentPackage({
  fileName,
  examConfig,
  savedQuestions,
  savedContexts,
  onProgress
}) {
  const orderedQuestions = sortQuestions(savedQuestions);
  const total =
    orderedQuestions.length +
    savedContexts.reduce(
      (sum, context) => sum + (context.pages?.length || 0),
      0
    );

  let current = 0;

  function progress(label) {
    current += 1;
    onProgress?.({
      current,
      total: Math.max(1, total),
      label
    });
  }

  const contextKeyMap = new Map();
  const lectures = [];

  for (let index = 0; index < savedContexts.length; index += 1) {
    const context = savedContexts[index];
    const key = `lectura-${index + 1}`;
    contextKeyMap.set(String(context.id), key);

    const pages = [];

    for (let pageIndex = 0; pageIndex < (context.pages || []).length; pageIndex += 1) {
      const page = context.pages[pageIndex];
      pages.push({
        pageNumber: page.pageNumber || null,
        image: await blobToDataUrl(page.imageBlob)
      });

      progress(`Lectura ${index + 1}`);
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }

    lectures.push({
      key,
      title: context.title || `Lectura ${index + 1}`,
      pages
    });
  }

  const questions = [];

  for (const question of orderedQuestions) {
    const contextKey =
      question.contextId !== undefined &&
      question.contextId !== null
        ? contextKeyMap.get(String(question.contextId)) || null
        : null;

    questions.push({
      key: `q-${String(
        question.id
      )}`,
      number: String(
        question.questionNumber
      ),
      pageNumber: question.pageNumber || null,
      pages: Array.isArray(question.pages)
        ? [...question.pages]
        : [question.pageNumber].filter(Boolean),
      image: await blobToDataUrl(question.imageBlob),
      alternatives: Array.isArray(question.alternatives)
        ? question.alternatives.map((alternative) => ({
            letter: String(alternative.letter || "").toUpperCase(),
            text: String(alternative.text || "")
          }))
        : [],
      lectureKey: contextKey
    });

    progress(`Pregunta ${question.questionNumber}`);
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  }

  const title =
    String(examConfig?.title || "").trim() ||
    String(fileName || "Examen").replace(/\.pdf$/i, "");

  return {
    format: STUDENT_PACKAGE_FORMAT,
    version: STUDENT_PACKAGE_VERSION,
    generatedAt: new Date().toISOString(),
    slug: slugifyExam(title),
    sourceFileName: fileName || "",
    config: {
      title,
      durationMinutes: Math.max(
        0,
        Number(examConfig?.durationMinutes) || 0
      ),
      questionOrder:
        examConfig?.questionOrder === "random"
          ? "random"
          : "normal",
      allowBack: examConfig?.allowBack !== false,
      instructions: String(examConfig?.instructions || ""),
      // La clave NO se publica. V22 resolverá la corrección/entrega.
      gradingMode: "teacher"
    },
    lectures,
    questions
  };
}

export function saveStudentPreviewPackage(studentPackage) {
  sessionStorage.setItem(
    PREVIEW_STORAGE_KEY,
    JSON.stringify(studentPackage)
  );
}

export function openStudentPreview(studentPackage) {
  saveStudentPreviewPackage(studentPackage);

  const url =
    `${window.location.origin}${window.location.pathname}` +
    `?modo=alumno&preview=1`;

  // La nueva pestaña debe conservar una copia del sessionStorage
  // del panel del profesor para poder leer el paquete de vista previa.
  // "noopener" impedía esa copia y provocaba el falso mensaje
  // "La vista previa expiró".
  const previewWindow = window.open(
    url,
    "_blank"
  );

  if (!previewWindow) {
    throw new Error(
      "El navegador bloqueó la pestaña de vista previa. Permite ventanas emergentes para este sitio e inténtalo nuevamente."
    );
  }
}

export function downloadStudentPackage(studentPackage) {
  const json = JSON.stringify(studentPackage);
  const blob = new Blob([json], {
    type: "application/json;charset=utf-8"
  });
  const url = URL.createObjectURL(blob);

  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${studentPackage.slug}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function validateStudentPackage(value) {
  if (
    value?.format !== STUDENT_PACKAGE_FORMAT ||
    Number(value?.version) !== STUDENT_PACKAGE_VERSION ||
    !Array.isArray(value?.questions) ||
    !value?.config?.title
  ) {
    throw new Error("El archivo del examen no tiene un formato válido.");
  }

  return value;
}

function questionAnswerKey(
  question,
  fallbackIndex = 0
) {
  if (question?.key) {
    return String(question.key);
  }

  return `legacy-${String(
    question?.number || fallbackIndex + 1
  )}-${fallbackIndex + 1}`;
}

function hashString(value = "") {
  let hash = 2166136261;

  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return hash >>> 0;
}

function mulberry32(seed) {
  return function random() {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deterministicShuffle(items, seedText) {
  const result = [...items];
  const random = mulberry32(hashString(seedText));

  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [result[index], result[swapIndex]] = [
      result[swapIndex],
      result[index]
    ];
  }

  return result;
}

function formatRemaining(seconds) {
  const value = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const secs = value % 60;

  if (hours > 0) {
    return [
      String(hours).padStart(2, "0"),
      String(minutes).padStart(2, "0"),
      String(secs).padStart(2, "0")
    ].join(":");
  }

  return [
    String(minutes).padStart(2, "0"),
    String(secs).padStart(2, "0")
  ].join(":");
}

function downloadAnswers({
  studentPackage,
  identity,
  answers,
  startedAt
}) {
  const response = {
    format: "COPACABANA_STUDENT_ANSWERS",
    version: 1,
    examSlug: studentPackage.slug,
    examTitle: studentPackage.config.title,
    student: {
      name: identity.name.trim(),
      dni: identity.dni.trim()
    },
    startedAt,
    completedAt: new Date().toISOString(),
    answers: studentPackage.questions.map(
      (question, index) => {
        const answerKey =
          questionAnswerKey(
            question,
            index
          );

        return {
          key: answerKey,
          number: question.number,
          answer:
            answers[answerKey] || ""
        };
      }
    )
  };

  const blob = new Blob([JSON.stringify(response, null, 2)], {
    type: "application/json;charset=utf-8"
  });

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  const studentPart = slugifyExam(
    identity.dni || identity.name || "alumno"
  );

  anchor.href = url;
  anchor.download = `${studentPackage.slug}-${studentPart}-respuestas.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export default function StudentExamApp() {
  const [studentPackage, setStudentPackage] = useState(null);
  const [loadState, setLoadState] = useState("loading");
  const [loadError, setLoadError] = useState("");
  const [screen, setScreen] = useState("intro");
  const [identity, setIdentity] = useState({
    name: "",
    dni: ""
  });
  const [answers, setAnswers] = useState({});
  const [currentIndex, setCurrentIndex] = useState(0);
  const [lectureOpen, setLectureOpen] = useState(false);
  const [startedAt, setStartedAt] = useState("");
  const [deadline, setDeadline] = useState(null);
  const [remainingSeconds, setRemainingSeconds] = useState(null);
  const [finishConfirmOpen, setFinishConfirmOpen] = useState(false);
  const [authenticatedStudent, setAuthenticatedStudent] = useState(false);
  const [publishedExamId, setPublishedExamId] = useState("");
  const [submissionState, setSubmissionState] = useState("idle");
  const [submissionResult, setSubmissionResult] = useState(null);
  const [submissionError, setSubmissionError] = useState("");
  const timerRef = useRef(null);
  const answersRef = useRef({});
  const startedAtRef = useRef("");
  const finishingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const params = new URLSearchParams(window.location.search);
        const preview = params.get("preview") === "1";
        let loaded;

        if (preview) {
          const raw = sessionStorage.getItem(PREVIEW_STORAGE_KEY);
          if (!raw) {
            throw new Error(
              "La vista previa expiró. Regresa al panel del profesor y vuelve a abrirla."
            );
          }

          loaded = JSON.parse(raw);
        } else {
          const examId =
            params.get("examenId");

          if (examId) {
            setPublishedExamId(
              String(examId)
            );

            const rawSession =
              sessionStorage.getItem(
                PORTAL_SESSION_KEY
              );

            if (!rawSession) {
              throw new Error(
                "Tu sesión de alumno expiró. Inicia sesión nuevamente."
              );
            }

            const session =
              JSON.parse(rawSession);

            if (
              session?.role !== "student" ||
              !session?.token
            ) {
              throw new Error(
                "La sesión del alumno no es válida."
              );
            }

            setIdentity({
              name:
                session.user?.name || "Alumno",
              dni:
                String(
                  session.user?.dni || ""
                )
            });

            setAuthenticatedStudent(true);

            loaded =
              await platformService
                .getStudentExamPackage(
                  session,
                  examId
                );
          } else {
            const slug = params.get("examen");

            if (!slug) {
              throw new Error(
                "No se indicó qué examen debe abrirse."
              );
            }

            const response = await fetch(
              `/examenes/${encodeURIComponent(slug)}.json`,
              { cache: "no-store" }
            );

            if (!response.ok) {
              throw new Error(
                `No se encontró el examen “${slug}” publicado.`
              );
            }

            loaded = await response.json();
          }
        }

        validateStudentPackage(loaded);

        if (!cancelled) {
          setStudentPackage(loaded);
          setLoadState("ready");
        }
      } catch (error) {
        console.error(error);

        if (!cancelled) {
          setLoadError(
            error?.message ||
              "No se pudo cargar el examen."
          );
          setLoadState("error");
        }
      }
    }

    load();

    return () => {
      cancelled = true;
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
      }
    };
  }, []);

  const orderedQuestions = useMemo(() => {
    if (!studentPackage) return [];

    const questions = [...studentPackage.questions];

    if (
      studentPackage.config.questionOrder === "random" &&
      identity.dni.trim()
    ) {
      return deterministicShuffle(
        questions,
        `${studentPackage.slug}:${identity.dni.trim()}`
      );
    }

    return questions;
  }, [studentPackage, identity.dni]);

  const lectureMap = useMemo(() => {
    const map = new Map();

    (studentPackage?.lectures || []).forEach((lecture) => {
      map.set(lecture.key, lecture);
    });

    return map;
  }, [studentPackage]);

  const answeredCount = Object.values(answers).filter(Boolean).length;
  const currentQuestion = orderedQuestions[currentIndex] || null;
  const currentLecture = currentQuestion?.lectureKey
    ? lectureMap.get(currentQuestion.lectureKey)
    : null;

  function startExam() {
    if (!identity.name.trim()) return;
    if (!identity.dni.trim()) return;

    const now = new Date();
    const iso = now.toISOString();
    const durationMinutes =
      Number(studentPackage.config.durationMinutes) || 0;

    setStartedAt(iso);
    startedAtRef.current = iso;
    setScreen("exam");
    setCurrentIndex(0);
    setLectureOpen(Boolean(currentLecture));

    if (durationMinutes > 0) {
      const nextDeadline =
        Date.now() + durationMinutes * 60 * 1000;

      setDeadline(nextDeadline);
      setRemainingSeconds(durationMinutes * 60);

      timerRef.current = window.setInterval(() => {
        const next = Math.max(
          0,
          Math.ceil((nextDeadline - Date.now()) / 1000)
        );

        setRemainingSeconds(next);

        if (next <= 0) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
          setFinishConfirmOpen(false);
          finishExam({
            automatic: true
          });
        }
      }, 1000);
    }
  }

  function chooseAnswer(letter) {
    if (!currentQuestion) return;

    const currentKey =
      questionAnswerKey(
        currentQuestion,
        currentIndex
      );

    setAnswers((current) => {
      const next = {
        ...current,
        [currentKey]:
          current[currentKey] === letter
            ? ""
            : letter
      };

      answersRef.current = next;
      return next;
    });
  }

  function goToQuestion(index) {
    if (
      !studentPackage.config.allowBack &&
      index < currentIndex
    ) {
      return;
    }

    if (index < 0 || index >= orderedQuestions.length) return;

    setCurrentIndex(index);
    const nextQuestion = orderedQuestions[index];
    setLectureOpen(Boolean(nextQuestion?.lectureKey));
  }

  function waitForRetry(milliseconds) {
    return new Promise((resolve) => {
      window.setTimeout(
        resolve,
        milliseconds
      );
    });
  }

  async function sendStudentSubmission() {
    const rawSession =
      sessionStorage.getItem(
        PORTAL_SESSION_KEY
      );

    if (!rawSession) {
      throw new Error(
        "Tu sesión expiró. Inicia sesión nuevamente."
      );
    }

    const session =
      JSON.parse(rawSession);

    if (
      session?.role !== "student" ||
      !session?.token
    ) {
      throw new Error(
        "La sesión del alumno no es válida."
      );
    }

    const payloadAnswers =
      studentPackage.questions.map(
        (question, index) => {
          const answerKey =
            questionAnswerKey(
              question,
              index
            );

          return {
            key: answerKey,
            number:
              String(question.number),
            answer:
              String(
                answersRef.current[
                  answerKey
                ] || ""
              ).toUpperCase()
          };
        }
      );

    let lastError = null;

    for (
      let attempt = 0;
      attempt < 3;
      attempt += 1
    ) {
      if (attempt > 0) {
        const base =
          900 *
          Math.pow(
            2,
            attempt - 1
          );

        const jitter =
          Math.floor(
            Math.random() * 700
          );

        await waitForRetry(
          base + jitter
        );
      }

      try {
        return await platformService
          .submitStudentExam(
            session,
            {
              examId:
                publishedExamId,
              answers:
                payloadAnswers,
              startedAt:
                startedAtRef.current ||
                startedAt
            }
          );
      } catch (error) {
        lastError = error;
      }
    }

    throw (
      lastError ||
      new Error(
        "No se pudo enviar la evaluación."
      )
    );
  }

  async function finishExam({
    automatic = false
  } = {}) {
    if (finishingRef.current) {
      return;
    }

    finishingRef.current = true;

    if (timerRef.current) {
      window.clearInterval(
        timerRef.current
      );
      timerRef.current = null;
    }

    setFinishConfirmOpen(false);
    setScreen("done");

    if (
      !authenticatedStudent ||
      !publishedExamId
    ) {
      setSubmissionState("local");
      finishingRef.current = false;
      return;
    }

    setSubmissionState("sending");
    setSubmissionError("");

    try {
      if (automatic) {
        // Una pequeña dispersión reduce el pico cuando
        // muchos alumnos llegan al límite de tiempo juntos.
        await waitForRetry(
          Math.floor(
            Math.random() * 1200
          )
        );
      }

      const result =
        await sendStudentSubmission();

      setSubmissionResult(
        result.resultado || null
      );
      setSubmissionState("success");
    } catch (error) {
      console.error(error);

      setSubmissionError(
        error?.message ||
          "No se pudieron enviar tus respuestas."
      );
      setSubmissionState("error");
    } finally {
      finishingRef.current = false;
    }
  }

  if (loadState === "loading") {
    return (
      <div className="studentPage centered">
        <div className="studentLoadingCard">
          <img
            src="/logo-copacabana.png"
            alt="Colegio Nuestra Señora de Copacabana"
          />
          <strong>Cargando examen…</strong>
          <span>Preparando la plataforma del alumno.</span>
        </div>
      </div>
    );
  }

  if (loadState === "error") {
    return (
      <div className="studentPage centered">
        <div className="studentErrorCard">
          <img
            src="/logo-copacabana.png"
            alt="Colegio Nuestra Señora de Copacabana"
          />
          <h1>No se pudo abrir el examen</h1>
          <p>{loadError}</p>
          <button onClick={() => window.location.reload()}>
            Intentar nuevamente
          </button>
        </div>
      </div>
    );
  }

  if (!studentPackage) return null;

  if (screen === "intro") {
    return (
      <div className="studentPage introPage">
        <header className="studentTopbar">
          <div className="studentBrand">
            <img
              src="/logo-copacabana.png"
              alt="Colegio Nuestra Señora de Copacabana"
            />
            <div>
              <strong>
                Colegio Nuestra Señora de Copacabana
              </strong>
              <span>Colegio · Academia</span>
            </div>
          </div>

          {authenticatedStudent && (
            <button
              className="studentBackPortal"
              type="button"
              onClick={() =>
                window.location.replace(
                  `${window.location.pathname}?modo=portal`
                )
              }
            >
              ← Mis cursos
            </button>
          )}
        </header>

        <main className="studentIntroMain">
          <section className="studentIntroHero">
            <div className="studentIntroBadge">
              Evaluación en línea
            </div>

            <h1>{studentPackage.config.title}</h1>

            <div className="studentIntroStats">
              <div>
                <strong>
                  {studentPackage.questions.length}
                </strong>
                <span>Preguntas</span>
              </div>
              <div>
                <strong>
                  {studentPackage.config.durationMinutes > 0
                    ? studentPackage.config.durationMinutes
                    : "∞"}
                </strong>
                <span>
                  {studentPackage.config.durationMinutes > 0
                    ? "Minutos"
                    : "Sin límite"}
                </span>
              </div>
              <div>
                <strong>
                  {studentPackage.lectures.length}
                </strong>
                <span>Lecturas</span>
              </div>
            </div>

            <div className="studentInstructions">
              <strong>Indicaciones</strong>
              <p>
                {studentPackage.config.instructions ||
                  "Lee cada pregunta con atención y selecciona una alternativa."}
              </p>
            </div>
          </section>

          <section className="studentIdentityCard">
            <p className="studentEyebrow">
              {authenticatedStudent
                ? "Cuenta verificada"
                : "Identificación del alumno"}
            </p>

            <h2>Antes de comenzar</h2>

            {authenticatedStudent ? (
              <>
                <p>
                  Estás ingresando con tu cuenta del colegio.
                  No necesitas escribir tus datos nuevamente.
                </p>

                <div className="studentVerifiedIdentity">
                  <div>
                    <span>Alumno</span>
                    <strong>
                      {identity.name}
                    </strong>
                  </div>

                  <div>
                    <span>DNI</span>
                    <strong>
                      {identity.dni}
                    </strong>
                  </div>
                </div>
              </>
            ) : (
              <>
                <p>
                  Ingresa tus datos. En esta etapa se guardan
                  únicamente en tu navegador y en el archivo de
                  respuestas que podrás entregar al profesor.
                </p>

                <label>
                  <span>Nombres y apellidos</span>
                  <input
                    value={identity.name}
                    onChange={(event) =>
                      setIdentity((current) => ({
                        ...current,
                        name: event.target.value
                      }))
                    }
                    placeholder="Ej. Andrea Pérez Ramos"
                    autoComplete="name"
                  />
                </label>

                <label>
                  <span>DNI</span>
                  <input
                    value={identity.dni}
                    onChange={(event) =>
                      setIdentity((current) => ({
                        ...current,
                        dni: event.target.value
                          .replace(/\D/g, "")
                          .slice(0, 8)
                      }))
                    }
                    inputMode="numeric"
                    placeholder="8 dígitos"
                  />
                </label>
              </>
            )}

            <button
              className="studentStartButton"
              onClick={startExam}
              disabled={
                !identity.name.trim() ||
                identity.dni.trim().length !== 8
              }
            >
              Comenzar examen →
            </button>

            <small>
              Al comenzar se iniciará el tiempo, si el examen tiene
              duración configurada.
            </small>
          </section>
        </main>
      </div>
    );
  }

  if (screen === "done") {
    const showServerResult =
      authenticatedStudent &&
      submissionState === "success" &&
      submissionResult?.mostrarResultado;

    return (
      <div className="studentPage centered donePage">
        <div className="studentDoneCard">
          <div className="doneCheck">
            {submissionState === "error"
              ? "!"
              : "✓"}
          </div>

          <p className="studentEyebrow">
            {submissionState === "sending"
              ? "Enviando evaluación"
              : submissionState === "error"
                ? "Entrega pendiente"
                : "Evaluación finalizada"}
          </p>

          <h1>
            {submissionState === "sending"
              ? "Enviando tus respuestas…"
              : submissionState === "error"
                ? "No se pudo confirmar la entrega"
                : authenticatedStudent
                  ? "Examen entregado"
                  : "Respuestas registradas"}
          </h1>

          {submissionState === "sending" ? (
            <div className="studentSubmitStatus">
              <div className="studentSubmitSpinner" />
              <strong>
                No cierres esta ventana.
              </strong>
              <span>
                El envío es pequeño; si la red falla,
                la plataforma reintentará automáticamente.
              </span>
            </div>
          ) : submissionState === "error" ? (
            <>
              <div className="studentSubmitError">
                <strong>
                  Tus respuestas siguen en este navegador.
                </strong>
                <span>
                  {submissionError}
                </span>
              </div>

              <div className="studentDoneActions">
                <button
                  className="studentStartButton"
                  onClick={() =>
                    finishExam()
                  }
                >
                  Reintentar envío
                </button>

                <button
                  className="studentDownloadAnswers secondary"
                  onClick={() =>
                    downloadAnswers({
                      studentPackage,
                      identity,
                      answers:
                        answersRef.current,
                      startedAt:
                        startedAtRef.current ||
                        startedAt
                    })
                  }
                >
                  Descargar respaldo
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="doneStats">
                <div>
                  <strong>
                    {showServerResult
                      ? submissionResult.correctas
                      : answeredCount}
                  </strong>
                  <span>
                    {showServerResult
                      ? "Correctas"
                      : "Respondidas"}
                  </span>
                </div>

                <div>
                  <strong>
                    {showServerResult
                      ? submissionResult.incorrectas
                      : orderedQuestions.length -
                        answeredCount}
                  </strong>
                  <span>
                    {showServerResult
                      ? "Incorrectas"
                      : "Sin responder"}
                  </span>
                </div>

                <div>
                  <strong>
                    {showServerResult
                      ? submissionResult.sinResponder
                      : orderedQuestions.length}
                  </strong>
                  <span>
                    {showServerResult
                      ? "En blanco"
                      : "Total"}
                  </span>
                </div>
              </div>

              {authenticatedStudent ? (
                <>
                  {showServerResult ? (
                    <div className="studentFinalGrade">
                      <span>
                        Resultado final
                      </span>
                      <strong>
                        {Number(
                          submissionResult.nota20 || 0
                        ).toFixed(2)}
                        <small>/20</small>
                      </strong>
                      <p>
                        {Number(
                          submissionResult.porcentaje || 0
                        ).toFixed(1)}
                        % de respuestas correctas
                      </p>
                    </div>
                  ) : (
                    <div className="studentSubmitSuccess">
                      <strong>
                        ✓ Entrega registrada correctamente
                      </strong>
                      <span>
                        El profesor podrá ver tu resultado
                        desde su panel.
                      </span>
                    </div>
                  )}

                  <button
                    className="studentBackCoursesButton"
                    type="button"
                    onClick={() =>
                      window.location.replace(
                        `${window.location.pathname}?modo=portal`
                      )
                    }
                  >
                    ← Volver a mis cursos
                  </button>
                </>
              ) : (
                <>
                  <p>
                    Esta es una vista previa. No se envió
                    ninguna respuesta al colegio.
                  </p>

                  <button
                    className="studentDownloadAnswers"
                    onClick={() =>
                      downloadAnswers({
                        studentPackage,
                        identity,
                        answers:
                          answersRef.current,
                        startedAt:
                          startedAtRef.current ||
                          startedAt
                      })
                    }
                  >
                    ↓ Descargar respuestas de prueba
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="studentPage examPage">
      <header className="studentExamHeader">
        <div className="studentBrand compact">
          <img
            src="/logo-copacabana.png"
            alt="Colegio Nuestra Señora de Copacabana"
          />
          <div>
            <strong>{studentPackage.config.title}</strong>
            <span>
              {identity.name} · DNI {identity.dni}
            </span>
          </div>
        </div>

        <div className="studentExamHeaderStats">
          <div>
            <span>Respondidas</span>
            <strong>
              {answeredCount}/{orderedQuestions.length}
            </strong>
          </div>

          {remainingSeconds !== null && (
            <div
              className={
                remainingSeconds <= 300
                  ? "studentTimer danger"
                  : "studentTimer"
              }
            >
              <span>Tiempo</span>
              <strong>
                {formatRemaining(remainingSeconds)}
              </strong>
            </div>
          )}
        </div>
      </header>

      <div className="studentProgressBar">
        <span
          style={{
            width: `${
              orderedQuestions.length
                ? (answeredCount / orderedQuestions.length) * 100
                : 0
            }%`
          }}
        />
      </div>

      <main className="studentExamLayout">
        <aside className="studentNavigator">
          <div className="navigatorTitle">
            <strong>Preguntas</strong>
            <span>
              {currentIndex + 1} de {orderedQuestions.length}
            </span>
          </div>

          <div className="studentQuestionGrid">
            {orderedQuestions.map((question, index) => {
              const answerKey =
                questionAnswerKey(
                  question,
                  index
                );
              const answered =
                Boolean(
                  answers[answerKey]
                );
              const current = index === currentIndex;
              const locked =
                !studentPackage.config.allowBack &&
                index < currentIndex;

              return (
                <button
                  key={`${question.number}-${index}`}
                  className={[
                    "studentQuestionDot",
                    answered ? "answered" : "",
                    current ? "current" : "",
                    locked ? "locked" : ""
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() => goToQuestion(index)}
                  disabled={locked}
                >
                  {question.number}
                </button>
              );
            })}
          </div>
        </aside>

        <section className="studentQuestionStage">
          <div className="studentQuestionHeading">
            <div>
              <p className="studentEyebrow">
                Pregunta {currentQuestion?.number}
              </p>
              <h2>
                Pregunta {currentIndex + 1} de{" "}
                {orderedQuestions.length}
              </h2>
            </div>

            {currentLecture && (
              <button
                className={
                  lectureOpen
                    ? "lectureToggle active"
                    : "lectureToggle"
                }
                onClick={() =>
                  setLectureOpen((current) => !current)
                }
              >
                {lectureOpen
                  ? "Ocultar lectura"
                  : "Ver lectura asociada"}
              </button>
            )}
          </div>

          {currentLecture && lectureOpen && (
            <div className="studentLectureCard">
              <div className="studentLectureHeader">
                <strong>{currentLecture.title}</strong>
                <span>
                  {currentLecture.pages.length} pág.
                </span>
              </div>

              <div className="studentLecturePages">
                {currentLecture.pages.map((page, index) => (
                  <img
                    key={`${currentLecture.key}-${index}`}
                    src={page.image}
                    alt={`${currentLecture.title} - página ${
                      index + 1
                    }`}
                  />
                ))}
              </div>
            </div>
          )}

          <div className="studentQuestionImageWrap">
            <img
              src={currentQuestion?.image}
              alt={`Pregunta ${currentQuestion?.number}`}
            />
          </div>

          <div className="studentAlternativeList">
            {(currentQuestion?.alternatives || []).map(
              (alternative) => (
                <button
                  key={alternative.letter}
                  className={
                    answers[
                      questionAnswerKey(
                        currentQuestion,
                        currentIndex
                      )
                    ] === alternative.letter
                      ? "studentAlternative active"
                      : "studentAlternative"
                  }
                  onClick={() =>
                    chooseAnswer(alternative.letter)
                  }
                >
                  <span className="studentAlternativeLetter">
                    {alternative.letter}
                  </span>
                  <span className="studentAlternativeText">
                    {alternative.text ||
                      `Alternativa ${alternative.letter}`}
                  </span>
                </button>
              )
            )}
          </div>

          <div className="studentQuestionActions">
            <button
              className="studentPrev"
              onClick={() => goToQuestion(currentIndex - 1)}
              disabled={
                currentIndex === 0 ||
                !studentPackage.config.allowBack
              }
            >
              ← Anterior
            </button>

            {currentIndex < orderedQuestions.length - 1 ? (
              <button
                className="studentNext"
                onClick={() => goToQuestion(currentIndex + 1)}
              >
                Siguiente →
              </button>
            ) : (
              <button
                className="studentFinish"
                onClick={() => setFinishConfirmOpen(true)}
              >
                Finalizar examen
              </button>
            )}
          </div>
        </section>
      </main>

      {finishConfirmOpen && (
        <div className="studentModalBackdrop">
          <div className="studentFinishModal">
            <p className="studentEyebrow">
              Confirmar entrega
            </p>
            <h2>¿Finalizar el examen?</h2>
            <p>
              Has respondido {answeredCount} de{" "}
              {orderedQuestions.length} preguntas.
            </p>

            {answeredCount < orderedQuestions.length && (
              <div className="studentFinishWarning">
                Quedan{" "}
                {orderedQuestions.length - answeredCount} pregunta(s)
                sin responder.
              </div>
            )}

            <div className="studentFinishModalActions">
              <button
                onClick={() => setFinishConfirmOpen(false)}
              >
                Seguir revisando
              </button>
              <button
                className="confirm"
                onClick={() => finishExam()}
              >
                Sí, finalizar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
