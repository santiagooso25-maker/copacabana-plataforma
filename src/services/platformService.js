import { API_URL } from "../config/api";

async function apiRequest(payload) {
  if (!API_URL || API_URL === "PEGA_AQUI_LA_URL_DE_TU_APP_WEB") {
    throw new Error("La URL de COPACABANA - API todavía no está configurada.");
  }

  try {
    const response = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain;charset=utf-8"
      },
      body: JSON.stringify(payload),
      redirect: "follow"
    });

    if (!response.ok) {
      throw new Error(`La API respondió con el estado ${response.status}.`);
    }

    const result = await response.json();

    if (!result?.ok) {
      throw new Error(result?.mensaje || "No se pudo completar la operación.");
    }

    return result;
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(
        "No se pudo conectar con COPACABANA - API. Revisa tu conexión y la URL de Apps Script."
      );
    }

    throw error;
  }
}

function fullName(user) {
  return [user?.nombres, user?.apellidos]
    .filter(Boolean)
    .join(" ")
    .trim();
}

function buildSession(result, role) {
  return {
    role,
    token: result.token,
    expiresAt: result.expiresAt,
    user: {
      id: result.usuario.id,
      username: result.usuario.usuario,
      dni: result.usuario.dni,
      name:
        fullName(result.usuario) ||
        (role === "admin"
          ? "Administrador"
          : role === "teacher"
            ? "Profesor"
            : "Alumno"),
      gradeSection: result.usuario.gradoSeccion || "",
      grade: result.usuario.gradoSeccion || "Por asignar",
      section: "",
      mustChangePassword: Boolean(result.usuario.cambiarClave)
    }
  };
}

function requireAdminSession(session) {
  if (!session?.token || session?.role !== "admin") {
    throw new Error("La sesión administrativa no es válida.");
  }
  return session.token;
}

export const platformService = {
  provider: "google-apps-script",

  async loginStudent({ dni, password }) {
    const cleanDni = String(dni || "").replace(/\D/g, "");

    if (cleanDni.length !== 8) {
      throw new Error("El DNI debe tener 8 dígitos.");
    }

    if (!String(password || "").trim()) {
      throw new Error("Ingresa tu contraseña.");
    }

    const result = await apiRequest({
      accion: "login",
      rol: "ALUMNO",
      usuario: cleanDni,
      clave: String(password)
    });

    return buildSession(result, "student");
  },

  async loginTeacher({ username, password }) {
    const cleanUsername = String(username || "").trim();

    if (!cleanUsername || !String(password || "").trim()) {
      throw new Error("Completa usuario y contraseña.");
    }

    const result = await apiRequest({
      accion: "login",
      rol: "PROFESOR",
      usuario: cleanUsername,
      clave: String(password)
    });

    return buildSession(result, "teacher");
  },

  async loginAdmin({ username, password }) {
    const cleanUsername = String(username || "").trim();

    if (!cleanUsername || !String(password || "").trim()) {
      throw new Error("Completa usuario y contraseña.");
    }

    const result = await apiRequest({
      accion: "login",
      rol: "ADMINISTRADOR",
      usuario: cleanUsername,
      clave: String(password)
    });

    return buildSession(result, "admin");
  },

  async changePassword({ session, currentPassword, newPassword }) {
    if (!session?.token) {
      throw new Error("La sesión no es válida. Cierra sesión e ingresa nuevamente.");
    }

    if (String(newPassword || "").length < 10) {
      throw new Error("La nueva contraseña debe tener al menos 10 caracteres.");
    }

    const result = await apiRequest({
      accion: "cambiarClave",
      token: session.token,
      claveActual: String(currentPassword || ""),
      nuevaClave: String(newPassword || "")
    });

    return {
      ...session,
      token: result.token || session.token,
      expiresAt: result.expiresAt || session.expiresAt,
      user: {
        ...session.user,
        mustChangePassword: false
      }
    };
  },

  async getAdminStudents(session) {
    const result = await apiRequest({
      accion: "adminAlumnos",
      token: requireAdminSession(session)
    });

    return {
      students: result.alumnos || [],
      groups: result.grupos || [],
      summary: result.resumen || { total: 0, activos: 0, inactivos: 0 }
    };
  },

  async createStudent(session, data) {
    return apiRequest({
      accion: "crearAlumno",
      token: requireAdminSession(session),
      dni: data.dni,
      nombres: data.nombres,
      apellidos: data.apellidos,
      gradoSeccion: data.gradoSeccion
    });
  },

  async updateStudent(session, data) {
    return apiRequest({
      accion: "actualizarAlumno",
      token: requireAdminSession(session),
      idAlumno: data.id,
      dni: data.dni,
      nombres: data.nombres,
      apellidos: data.apellidos,
      gradoSeccion: data.gradoSeccion
    });
  },

  async setStudentStatus(session, idAlumno, estado) {
    return apiRequest({
      accion: "cambiarEstadoAlumno",
      token: requireAdminSession(session),
      idAlumno,
      estado
    });
  },

  async resetStudentPassword(session, idAlumno) {
    return apiRequest({
      accion: "restablecerClaveAlumno",
      token: requireAdminSession(session),
      idAlumno
    });
  },


  async validateTeacherSession(session) {
    if (
      !session ||
      session.role !== "teacher" ||
      !session.token
    ) {
      throw new Error("Sesión docente no válida.");
    }

    return apiRequest({
      accion: "validarSesion",
      token: session.token,
      rol: "PROFESOR"
    });
  },

  async publishTeacherExam(
    session,
    {
      assignmentId,
      studentPackage,
      answerKey
    }
  ) {
    if (
      !session ||
      session.role !== "teacher" ||
      !session.token
    ) {
      throw new Error("La sesión docente no es válida.");
    }

    if (!assignmentId) {
      throw new Error(
        "Selecciona el curso y salón del examen."
      );
    }

    if (!studentPackage?.config?.title) {
      throw new Error(
        "No se pudo preparar el examen para publicar."
      );
    }

    if (
      !Array.isArray(answerKey) ||
      answerKey.length === 0
    ) {
      throw new Error(
        "La clave del examen no está completa."
      );
    }

    return apiRequest({
      accion: "publicarExamenProfesor",
      token: session.token,
      idAsignacion: assignmentId,
      paquete: studentPackage,
      clave: answerKey
    });
  },

  async getTeacherResults(session) {
    if (
      !session ||
      session.role !== "teacher" ||
      !session.token
    ) {
      throw new Error(
        "La sesión docente no es válida."
      );
    }

    const result = await apiRequest({
      accion: "resultadosProfesor",
      token: session.token
    });

    return {
      results: result.resultados || [],
      summary: result.resumen || {
        total: 0,
        examenes: 0,
        promedioNota: 0,
        promedioPorcentaje: 0
      }
    };
  },

  async getTeacherResultDetail(
    session,
    resultId
  ) {
    if (
      !session ||
      session.role !== "teacher" ||
      !session.token
    ) {
      throw new Error(
        "La sesión docente no es válida."
      );
    }

    if (!resultId) {
      throw new Error(
        "No se indicó qué resultado abrir."
      );
    }

    const result = await apiRequest({
      accion: "detalleResultadoProfesor",
      token: session.token,
      idResultado: resultId
    });

    return result.detalle || null;
  },

  async submitStudentExam(
    session,
    {
      examId,
      answers,
      startedAt
    }
  ) {
    if (
      !session ||
      session.role !== "student" ||
      !session.token
    ) {
      throw new Error(
        "La sesión del alumno no es válida."
      );
    }

    if (!examId) {
      throw new Error(
        "No se identificó el examen."
      );
    }

    return apiRequest({
      accion: "entregarExamenAlumno",
      token: session.token,
      idExamen: examId,
      respuestas: Array.isArray(answers)
        ? answers
        : [],
      inicio: String(startedAt || "")
    });
  },

  async getTeacherCourses(session) {
    if (
      !session ||
      session.role !== "teacher" ||
      !session.token
    ) {
      throw new Error("La sesión docente no es válida.");
    }

    const result = await apiRequest({
      accion: "misCursosProfesor",
      token: session.token
    });

    return result.asignaciones || [];
  },

  async getAdminTeachers(session) {
    const result = await apiRequest({
      accion: "adminProfesores",
      token: requireAdminSession(session)
    });

    return {
      teachers: result.profesores || [],
      summary: result.resumen || {
        total: 0,
        activos: 0,
        inactivos: 0
      }
    };
  },

  async createTeacher(session, data) {
    return apiRequest({
      accion: "crearProfesor",
      token: requireAdminSession(session),
      usuario: data.usuario,
      nombres: data.nombres,
      apellidos: data.apellidos
    });
  },

  async updateTeacher(session, data) {
    return apiRequest({
      accion: "actualizarProfesor",
      token: requireAdminSession(session),
      idProfesor: data.id,
      usuario: data.usuario,
      nombres: data.nombres,
      apellidos: data.apellidos
    });
  },

  async setTeacherStatus(session, idProfesor, estado) {
    return apiRequest({
      accion: "cambiarEstadoProfesor",
      token: requireAdminSession(session),
      idProfesor,
      estado
    });
  },

  async resetTeacherPassword(session, idProfesor) {
    return apiRequest({
      accion: "restablecerClaveProfesor",
      token: requireAdminSession(session),
      idProfesor
    });
  },

  async getAdminAssignments(session) {
    const result = await apiRequest({
      accion: "adminAsignaciones",
      token: requireAdminSession(session)
    });

    return {
      assignments: result.asignaciones || [],
      teachers: result.profesores || [],
      courses: result.cursos || [],
      groups: result.grupos || [],
      summary: result.resumen || {
        total: 0,
        activas: 0,
        inactivas: 0
      }
    };
  },

  async createAssignment(session, data) {
    return apiRequest({
      accion: "crearAsignacion",
      token: requireAdminSession(session),
      idProfesor: data.idProfesor,
      idCurso: data.idCurso,
      idGradoSeccion: data.idGradoSeccion
    });
  },

  async updateAssignment(session, data) {
    return apiRequest({
      accion: "actualizarAsignacion",
      token: requireAdminSession(session),
      idAsignacion: data.id,
      idProfesor: data.idProfesor,
      idCurso: data.idCurso,
      idGradoSeccion: data.idGradoSeccion
    });
  },

  async setAssignmentStatus(
    session,
    idAsignacion,
    estado
  ) {
    return apiRequest({
      accion: "cambiarEstadoAsignacion",
      token: requireAdminSession(session),
      idAsignacion,
      estado
    });
  },

  async getStudentCourses(session) {
    if (
      !session ||
      session.role !== "student" ||
      !session.token
    ) {
      throw new Error(
        "La sesión del alumno no es válida."
      );
    }

    const result = await apiRequest({
      accion: "misCursosAlumno",
      token: session.token
    });

    return {
      courses: result.cursos || [],
      group: result.grupo || null
    };
  },

  async getCourseContent(
    session,
    courseId
  ) {
    if (
      !session ||
      session.role !== "student" ||
      !session.token
    ) {
      throw new Error(
        "La sesión del alumno no es válida."
      );
    }

    const result = await apiRequest({
      accion: "contenidoCursoAlumno",
      token: session.token,
      idCurso: courseId
    });

    return {
      courseId,
      materials:
        result.materiales || [],
      tasks:
        result.tareas || [],
      exams:
        result.examenes || []
    };
  },

  async getStudentExamPackage(
    session,
    examId
  ) {
    if (
      !session ||
      session.role !== "student" ||
      !session.token
    ) {
      throw new Error(
        "La sesión del alumno no es válida."
      );
    }

    const result = await apiRequest({
      accion: "abrirExamenAlumno",
      token: session.token,
      idExamen: examId
    });

    return result.paquete;
  }
};
