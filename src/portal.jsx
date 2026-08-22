import React, { useEffect, useMemo, useState } from "react";
import { COURSE_AREAS } from "./data/courses";
import { platformService } from "./services/platformService";
import "./portal.css";

const PORTAL_SESSION_KEY = "copacabana_portal_session_v1";

function CourseGlyph({ short }) {
  return (
    <div className="portalCourseGlyph" aria-hidden="true">
      <span>{short}</span>
      <i />
    </div>
  );
}

function RoleChooser({ onSelect }) {
  return (
    <div className="portalAccessGrid">
      <button className="portalRoleCard student" onClick={() => onSelect("student")}>
        <div className="portalRoleIcon">
          <span>01</span>
        </div>
        <div>
          <p>Acceso académico</p>
          <h2>Soy alumno</h2>
          <span>Ingresa con tu DNI y contraseña para ver cursos, tareas y exámenes.</span>
        </div>
        <b>Continuar →</b>
      </button>

      <button className="portalRoleCard teacher" onClick={() => onSelect("teacher")}>
        <div className="portalRoleIcon">
          <span>02</span>
        </div>
        <div>
          <p>Gestión docente</p>
          <h2>Soy profesor</h2>
          <span>Accede al panel para preparar materiales, tareas, exámenes y resultados.</span>
        </div>
        <b>Continuar →</b>
      </button>

      <button className="portalRoleCard admin" onClick={() => onSelect("admin")}>
        <div className="portalRoleIcon">
          <span>03</span>
        </div>
        <div>
          <p>Administración</p>
          <h2>Soy administrador</h2>
          <span>Gestiona alumnos, profesores, cursos, salones y asignaciones.</span>
        </div>
        <b>Continuar →</b>
      </button>
    </div>
  );
}

function LoginForm({ role, onBack, onSuccess }) {
  const isStudent = role === "student";
  const isAdmin = role === "admin";
  const [dni, setDni] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setError("");
    setBusy(true);

    try {
      const session = isStudent
        ? await platformService.loginStudent({ dni, password })
        : isAdmin
          ? await platformService.loginAdmin({ username, password })
          : await platformService.loginTeacher({ username, password });

      sessionStorage.setItem(PORTAL_SESSION_KEY, JSON.stringify(session));
      onSuccess(session);
    } catch (err) {
      setError(err?.message || "No se pudo iniciar sesión.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="portalLoginCard">
      <button className="portalBack" onClick={onBack}>← Volver</button>

      <div className="portalLoginHeading">
        <p>
          {isStudent
            ? "Acceso del alumno"
            : isAdmin
              ? "Acceso del administrador"
              : "Acceso del profesor"}
        </p>
        <h2>Inicio de sesión</h2>
        <span>
          {isStudent
            ? "Ingresa con tu DNI y contraseña."
            : isAdmin
              ? "Acceso protegido conectado a COPACABANA - API."
              : "Ingresa con tu usuario y contraseña de profesor."}
        </span>
      </div>

      <form onSubmit={submit}>
        {isStudent ? (
          <label>
            <span>DNI / Usuario</span>
            <input
              value={dni}
              onChange={(event) => setDni(event.target.value.replace(/\D/g, "").slice(0, 8))}
              inputMode="numeric"
              placeholder="8 dígitos"
              autoComplete="username"
            />
          </label>
        ) : (
          <label>
            <span>Usuario o correo</span>
            <input
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder={isAdmin ? "Usuario administrador" : "Usuario del profesor"}
              autoComplete="username"
            />
          </label>
        )}

        <label>
          <span>Contraseña</span>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="••••••••"
            autoComplete="current-password"
          />
        </label>

        {error && <div className="portalLoginError">{error}</div>}

        <button className="portalLoginSubmit" disabled={busy}>
          {busy ? "Verificando…" : "Ingresar"}
        </button>
      </form>

      <div className="portalModeNotice real">
        <strong>Acceso conectado</strong>
        <span>
          Las credenciales se validan mediante COPACABANA - API y la base de datos del colegio.
        </span>
      </div>
    </div>
  );
}


function PasswordChangeGate({
  session,
  onUpdated,
  onLogout
}) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setError("");

    if (newPassword !== confirmPassword) {
      setError("Las contraseñas nuevas no coinciden.");
      return;
    }

    if (newPassword === currentPassword) {
      setError("La nueva contraseña debe ser diferente a la actual.");
      return;
    }

    setBusy(true);

    try {
      const updated = await platformService.changePassword({
        session,
        currentPassword,
        newPassword
      });

      sessionStorage.setItem(
        PORTAL_SESSION_KEY,
        JSON.stringify(updated)
      );

      onUpdated(updated);
    } catch (err) {
      setError(
        err?.message ||
          "No se pudo cambiar la contraseña."
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="portalStudentShell">
      <header className="portalStudentTopbar">
        <div className="portalBrand compact">
          <img
            src="/logo-copacabana.png"
            alt="Colegio Nuestra Señora de Copacabana"
          />
          <div>
            <strong>
              Colegio Nuestra Señora de Copacabana
            </strong>
            <span>Seguridad de la cuenta</span>
          </div>
        </div>

        <button onClick={onLogout}>
          Cerrar sesión
        </button>
      </header>

      <main className="portalPasswordMain">
        <section className="portalPasswordCard">
          <div className="portalPasswordHeading">
            <p>Primer acceso</p>
            <h1>Crea tu contraseña definitiva</h1>
            <span>
              Por seguridad, esta cuenta debe cambiar la
              contraseña antes de continuar.
            </span>
          </div>

          <div className="portalPasswordIdentity">
            <strong>{session.user.name}</strong>
            <span>
              {session.role === "student"
                ? `DNI ${session.user.dni}`
                : `Usuario ${session.user.username}`}
            </span>
          </div>

          <form onSubmit={submit}>
            <label>
              <span>Contraseña actual</span>
              <input
                type="password"
                value={currentPassword}
                onChange={(event) =>
                  setCurrentPassword(event.target.value)
                }
                autoComplete="current-password"
                placeholder="••••••••••"
              />
            </label>

            <label>
              <span>Nueva contraseña</span>
              <input
                type="password"
                value={newPassword}
                onChange={(event) =>
                  setNewPassword(event.target.value)
                }
                autoComplete="new-password"
                placeholder="Mínimo 10 caracteres"
              />
            </label>

            <label>
              <span>Repite la nueva contraseña</span>
              <input
                type="password"
                value={confirmPassword}
                onChange={(event) =>
                  setConfirmPassword(event.target.value)
                }
                autoComplete="new-password"
                placeholder="Repite la contraseña"
              />
            </label>

            {error && (
              <div className="portalLoginError">
                {error}
              </div>
            )}

            <button
              className="portalLoginSubmit"
              disabled={busy}
            >
              {busy
                ? "Actualizando…"
                : "Guardar nueva contraseña"}
            </button>
          </form>

          <div className="portalPasswordSecurity">
            <strong>Protección de contraseña</strong>
            <span>
              La plataforma no guarda tu contraseña en texto
              visible. La base conserva únicamente su
              verificación protegida.
            </span>
          </div>
        </section>
      </main>
    </div>
  );
}


function StudentsAdmin({ session, onBack, onLogout }) {
  const EMPTY_FORM = {
    id: "",
    dni: "",
    nombres: "",
    apellidos: "",
    gradoSeccion: ""
  };

  const [students, setStudents] = useState([]);
  const [groups, setGroups] = useState([]);
  const [summary, setSummary] = useState({ total: 0, activos: 0, inactivos: 0 });
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("TODOS");
  const [form, setForm] = useState(EMPTY_FORM);
  const [editing, setEditing] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      const data = await platformService.getAdminStudents(session);
      setStudents(data.students);
      setGroups(data.groups);
      setSummary(data.summary);
    } catch (err) {
      setError(err?.message || "No se pudo cargar la lista de alumnos.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((student) => {
      if (filter !== "TODOS" && student.estado !== filter) return false;
      if (!q) return true;
      const text = [
        student.dni,
        student.nombres,
        student.apellidos,
        student.grupoEtiqueta,
        student.id
      ].join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [students, search, filter]);

  function startCreate() {
    setForm({ ...EMPTY_FORM, gradoSeccion: groups[0]?.id || "" });
    setEditing(false);
    setShowForm(true);
    setError("");
    setMessage("");
  }

  function startEdit(student) {
    setForm({
      id: student.id,
      dni: student.dni,
      nombres: student.nombres,
      apellidos: student.apellidos,
      gradoSeccion: student.gradoSeccion
    });
    setEditing(true);
    setShowForm(true);
    setError("");
    setMessage("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");

    try {
      const result = editing
        ? await platformService.updateStudent(session, form)
        : await platformService.createStudent(session, form);

      setMessage(result.mensaje || (editing ? "Alumno actualizado." : "Alumno creado."));
      setShowForm(false);
      setForm(EMPTY_FORM);
      setEditing(false);
      await load();
    } catch (err) {
      setError(err?.message || "No se pudo guardar el alumno.");
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(student) {
    const next = student.estado === "ACTIVO" ? "INACTIVO" : "ACTIVO";
    const verb = next === "ACTIVO" ? "activar" : "desactivar";
    if (!window.confirm(`¿Seguro que deseas ${verb} a ${student.nombres} ${student.apellidos}?`)) {
      return;
    }

    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await platformService.setStudentStatus(session, student.id, next);
      setMessage(result.mensaje || "Estado actualizado.");
      await load();
    } catch (err) {
      setError(err?.message || "No se pudo cambiar el estado.");
    } finally {
      setBusy(false);
    }
  }

  async function resetPassword(student) {
    if (!window.confirm(
      `La contraseña temporal de ${student.nombres} volverá a ser su DNI y deberá cambiarla al ingresar. ¿Continuar?`
    )) {
      return;
    }

    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await platformService.resetStudentPassword(session, student.id);
      setMessage(result.mensaje || "Contraseña restablecida.");
      await load();
    } catch (err) {
      setError(err?.message || "No se pudo restablecer la contraseña.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="portalStudentShell">
      <header className="portalStudentTopbar">
        <div className="portalBrand compact">
          <img src="/logo-copacabana.png" alt="Colegio Nuestra Señora de Copacabana" />
          <div>
            <strong>Colegio Nuestra Señora de Copacabana</strong>
            <span>Administración · Alumnos</span>
          </div>
        </div>
        <button onClick={onLogout}>Cerrar sesión</button>
      </header>

      <main className="portalStudentsMain">
        <div className="portalStudentsTopline">
          <button className="portalCourseBack" onClick={onBack}>← Administración</button>
          <button className="portalPrimarySmall" onClick={startCreate}>+ Nuevo alumno</button>
        </div>

        <section className="portalStudentsHero">
          <div>
            <p>Gestión académica</p>
            <h1>Alumnos</h1>
            <span>Crear, editar, activar, desactivar y restablecer accesos.</span>
          </div>
          <div className="portalStudentStats">
            <div><strong>{summary.total}</strong><span>Total</span></div>
            <div><strong>{summary.activos}</strong><span>Activos</span></div>
            <div><strong>{summary.inactivos}</strong><span>Inactivos</span></div>
          </div>
        </section>

        {message && <div className="portalSuccessNotice">{message}</div>}
        {error && <div className="portalLoginError portalWideError">{error}</div>}

        {showForm && (
          <section className="portalStudentFormCard">
            <div className="portalStudentFormHeading">
              <div>
                <p>{editing ? "Editar registro" : "Nueva cuenta"}</p>
                <h2>{editing ? "Editar alumno" : "Crear alumno"}</h2>
                <span>
                  {editing
                    ? "Actualiza los datos académicos del alumno."
                    : "La contraseña inicial será su DNI y deberá cambiarla en el primer acceso."}
                </span>
              </div>
              <button type="button" onClick={() => setShowForm(false)}>Cerrar</button>
            </div>

            <form onSubmit={submit} className="portalStudentForm">
              <label>
                <span>DNI</span>
                <input
                  value={form.dni}
                  onChange={(event) => setForm({
                    ...form,
                    dni: event.target.value.replace(/\D/g, "").slice(0, 8)
                  })}
                  inputMode="numeric"
                  placeholder="8 dígitos"
                />
              </label>

              <label>
                <span>Nombres</span>
                <input
                  value={form.nombres}
                  onChange={(event) => setForm({ ...form, nombres: event.target.value })}
                  placeholder="Nombres del alumno"
                />
              </label>

              <label>
                <span>Apellidos</span>
                <input
                  value={form.apellidos}
                  onChange={(event) => setForm({ ...form, apellidos: event.target.value })}
                  placeholder="Apellidos del alumno"
                />
              </label>

              <label>
                <span>Grado / sección</span>
                <select
                  value={form.gradoSeccion}
                  onChange={(event) => setForm({ ...form, gradoSeccion: event.target.value })}
                >
                  <option value="">Selecciona un grupo</option>
                  {groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.etiqueta}
                    </option>
                  ))}
                </select>
              </label>

              <div className="portalStudentFormActions">
                <button type="button" onClick={() => setShowForm(false)}>Cancelar</button>
                <button className="portalLoginSubmit" disabled={busy}>
                  {busy ? "Guardando…" : editing ? "Guardar cambios" : "Crear alumno"}
                </button>
              </div>
            </form>
          </section>
        )}

        <section className="portalStudentsTools">
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar por nombre, DNI, salón o ID"
          />
          <div className="portalFilterTabs">
            {["TODOS", "ACTIVO", "INACTIVO"].map((value) => (
              <button
                key={value}
                className={filter === value ? "active" : ""}
                onClick={() => setFilter(value)}
              >
                {value === "TODOS" ? "Todos" : value === "ACTIVO" ? "Activos" : "Inactivos"}
              </button>
            ))}
          </div>
        </section>

        <section className="portalStudentsList">
          {loading ? (
            <div className="portalCoursesLoading">Cargando alumnos…</div>
          ) : filtered.length === 0 ? (
            <div className="portalStudentsEmpty">
              <strong>No hay alumnos para mostrar</strong>
              <span>Usa “Nuevo alumno” para crear la primera cuenta.</span>
            </div>
          ) : (
            filtered.map((student) => (
              <article className="portalStudentRow" key={student.id}>
                <div className="portalStudentAvatar">
                  {(student.nombres?.[0] || "A")}{(student.apellidos?.[0] || "")}
                </div>
                <div className="portalStudentIdentity">
                  <strong>{student.nombres} {student.apellidos}</strong>
                  <span>DNI {student.dni} · {student.id}</span>
                </div>
                <div className="portalStudentGroup">
                  <span>Salón</span>
                  <strong>{student.grupoEtiqueta}</strong>
                </div>
                <div className={`portalStudentState ${student.estado === "ACTIVO" ? "active" : "inactive"}`}>
                  {student.estado === "ACTIVO" ? "Activo" : "Inactivo"}
                </div>
                <div className="portalStudentActions">
                  <button onClick={() => startEdit(student)}>Editar</button>
                  <button onClick={() => resetPassword(student)}>Restablecer clave</button>
                  <button className="dangerGhost" onClick={() => changeStatus(student)}>
                    {student.estado === "ACTIVO" ? "Desactivar" : "Activar"}
                  </button>
                </div>
              </article>
            ))
          )}
        </section>
      </main>
    </div>
  );
}


function TeachersAdmin({ session, onBack, onLogout }) {
  const EMPTY_FORM = {
    id: "",
    usuario: "",
    nombres: "",
    apellidos: ""
  };

  const [teachers, setTeachers] = useState([]);
  const [summary, setSummary] = useState({
    total: 0,
    activos: 0,
    inactivos: 0
  });
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("TODOS");
  const [form, setForm] = useState(EMPTY_FORM);
  const [editing, setEditing] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    setError("");

    try {
      const data =
        await platformService.getAdminTeachers(session);

      setTeachers(data.teachers);
      setSummary(data.summary);
    } catch (err) {
      setError(
        err?.message ||
          "No se pudo cargar la lista de profesores."
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();

    return teachers.filter((teacher) => {
      if (
        filter !== "TODOS" &&
        teacher.estado !== filter
      ) {
        return false;
      }

      if (!q) return true;

      const text = [
        teacher.usuario,
        teacher.nombres,
        teacher.apellidos,
        teacher.id
      ]
        .join(" ")
        .toLowerCase();

      return text.includes(q);
    });
  }, [teachers, search, filter]);

  function startCreate() {
    setForm(EMPTY_FORM);
    setEditing(false);
    setShowForm(true);
    setError("");
    setMessage("");
  }

  function startEdit(teacher) {
    setForm({
      id: teacher.id,
      usuario: teacher.usuario,
      nombres: teacher.nombres,
      apellidos: teacher.apellidos
    });

    setEditing(true);
    setShowForm(true);
    setError("");
    setMessage("");

    window.scrollTo({
      top: 0,
      behavior: "smooth"
    });
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");

    try {
      const result = editing
        ? await platformService.updateTeacher(
            session,
            form
          )
        : await platformService.createTeacher(
            session,
            form
          );

      setMessage(
        result.mensaje ||
          (editing
            ? "Profesor actualizado."
            : "Profesor creado.")
      );

      setShowForm(false);
      setForm(EMPTY_FORM);
      setEditing(false);

      await load();
    } catch (err) {
      setError(
        err?.message ||
          "No se pudo guardar el profesor."
      );
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(teacher) {
    const next =
      teacher.estado === "ACTIVO"
        ? "INACTIVO"
        : "ACTIVO";

    const verb =
      next === "ACTIVO"
        ? "activar"
        : "desactivar";

    if (
      !window.confirm(
        `¿Seguro que deseas ${verb} a ${teacher.nombres} ${teacher.apellidos}?`
      )
    ) {
      return;
    }

    setBusy(true);
    setError("");
    setMessage("");

    try {
      const result =
        await platformService.setTeacherStatus(
          session,
          teacher.id,
          next
        );

      setMessage(
        result.mensaje ||
          "Estado actualizado."
      );

      await load();
    } catch (err) {
      setError(
        err?.message ||
          "No se pudo cambiar el estado."
      );
    } finally {
      setBusy(false);
    }
  }

  async function resetPassword(teacher) {
    if (
      !window.confirm(
        `La contraseña temporal de ${teacher.nombres} volverá a ser su usuario (${teacher.usuario}) y deberá cambiarla al ingresar. ¿Continuar?`
      )
    ) {
      return;
    }

    setBusy(true);
    setError("");
    setMessage("");

    try {
      const result =
        await platformService.resetTeacherPassword(
          session,
          teacher.id
        );

      setMessage(
        result.mensaje ||
          "Contraseña restablecida."
      );

      await load();
    } catch (err) {
      setError(
        err?.message ||
          "No se pudo restablecer la contraseña."
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="portalStudentShell">
      <header className="portalStudentTopbar">
        <div className="portalBrand compact">
          <img
            src="/logo-copacabana.png"
            alt="Colegio Nuestra Señora de Copacabana"
          />
          <div>
            <strong>
              Colegio Nuestra Señora de Copacabana
            </strong>
            <span>Administración · Profesores</span>
          </div>
        </div>

        <button onClick={onLogout}>
          Cerrar sesión
        </button>
      </header>

      <main className="portalStudentsMain">
        <div className="portalStudentsTopline">
          <button
            className="portalCourseBack"
            onClick={onBack}
          >
            ← Administración
          </button>

          <button
            className="portalPrimarySmall"
            onClick={startCreate}
          >
            + Nuevo profesor
          </button>
        </div>

        <section className="portalStudentsHero">
          <div>
            <p>Gestión docente</p>
            <h1>Profesores</h1>
            <span>
              Crear, editar, activar, desactivar y
              restablecer accesos.
            </span>
          </div>

          <div className="portalStudentStats">
            <div>
              <strong>{summary.total}</strong>
              <span>Total</span>
            </div>
            <div>
              <strong>{summary.activos}</strong>
              <span>Activos</span>
            </div>
            <div>
              <strong>{summary.inactivos}</strong>
              <span>Inactivos</span>
            </div>
          </div>
        </section>

        {message && (
          <div className="portalSuccessNotice">
            {message}
          </div>
        )}

        {error && (
          <div className="portalLoginError portalWideError">
            {error}
          </div>
        )}

        {showForm && (
          <section className="portalStudentFormCard">
            <div className="portalStudentFormHeading">
              <div>
                <p>
                  {editing
                    ? "Editar registro"
                    : "Nueva cuenta"}
                </p>
                <h2>
                  {editing
                    ? "Editar profesor"
                    : "Crear profesor"}
                </h2>
                <span>
                  {editing
                    ? "Actualiza los datos de acceso del profesor."
                    : "La contraseña inicial será su usuario y deberá cambiarla en el primer acceso."}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setShowForm(false)}
              >
                Cerrar
              </button>
            </div>

            <form
              onSubmit={submit}
              className="portalStudentForm portalTeacherForm"
            >
              <label>
                <span>Usuario</span>
                <input
                  value={form.usuario}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      usuario:
                        event.target.value
                          .toLowerCase()
                          .replace(/\s/g, "")
                          .slice(0, 80)
                    })
                  }
                  placeholder="Ej. jperez"
                  autoComplete="off"
                />
              </label>

              <label>
                <span>Nombres</span>
                <input
                  value={form.nombres}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      nombres: event.target.value
                    })
                  }
                  placeholder="Nombres del profesor"
                />
              </label>

              <label>
                <span>Apellidos</span>
                <input
                  value={form.apellidos}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      apellidos: event.target.value
                    })
                  }
                  placeholder="Apellidos del profesor"
                />
              </label>

              <div className="portalStudentFormActions">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                >
                  Cancelar
                </button>

                <button
                  className="portalLoginSubmit"
                  disabled={busy}
                >
                  {busy
                    ? "Guardando…"
                    : editing
                      ? "Guardar cambios"
                      : "Crear profesor"}
                </button>
              </div>
            </form>
          </section>
        )}

        <section className="portalStudentsTools">
          <input
            value={search}
            onChange={(event) =>
              setSearch(event.target.value)
            }
            placeholder="Buscar por nombre, usuario o ID"
          />

          <div className="portalFilterTabs">
            {[
              "TODOS",
              "ACTIVO",
              "INACTIVO"
            ].map((value) => (
              <button
                key={value}
                className={
                  filter === value ? "active" : ""
                }
                onClick={() => setFilter(value)}
              >
                {value === "TODOS"
                  ? "Todos"
                  : value === "ACTIVO"
                    ? "Activos"
                    : "Inactivos"}
              </button>
            ))}
          </div>
        </section>

        <section className="portalStudentsList">
          {loading ? (
            <div className="portalCoursesLoading">
              Cargando profesores…
            </div>
          ) : filtered.length === 0 ? (
            <div className="portalStudentsEmpty">
              <strong>
                No hay profesores para mostrar
              </strong>
              <span>
                Usa “Nuevo profesor” para crear la
                primera cuenta.
              </span>
            </div>
          ) : (
            filtered.map((teacher) => (
              <article
                className="portalStudentRow"
                key={teacher.id}
              >
                <div className="portalStudentAvatar teacher">
                  {(teacher.nombres?.[0] || "P")}
                  {(teacher.apellidos?.[0] || "")}
                </div>

                <div className="portalStudentIdentity">
                  <strong>
                    {teacher.nombres}{" "}
                    {teacher.apellidos}
                  </strong>
                  <span>
                    Usuario {teacher.usuario} ·{" "}
                    {teacher.id}
                  </span>
                </div>

                <div className="portalStudentGroup">
                  <span>Acceso</span>
                  <strong>
                    {teacher.cambiarClave
                      ? "Cambio de clave pendiente"
                      : "Clave configurada"}
                  </strong>
                </div>

                <div
                  className={`portalStudentState ${
                    teacher.estado === "ACTIVO"
                      ? "active"
                      : "inactive"
                  }`}
                >
                  {teacher.estado === "ACTIVO"
                    ? "Activo"
                    : "Inactivo"}
                </div>

                <div className="portalStudentActions">
                  <button
                    onClick={() =>
                      startEdit(teacher)
                    }
                  >
                    Editar
                  </button>

                  <button
                    onClick={() =>
                      resetPassword(teacher)
                    }
                  >
                    Restablecer clave
                  </button>

                  <button
                    className="dangerGhost"
                    onClick={() =>
                      changeStatus(teacher)
                    }
                  >
                    {teacher.estado === "ACTIVO"
                      ? "Desactivar"
                      : "Activar"}
                  </button>
                </div>
              </article>
            ))
          )}
        </section>
      </main>
    </div>
  );
}


function AssignmentsAdmin({
  session,
  onBack,
  onLogout
}) {
  const EMPTY_FORM = {
    id: "",
    idProfesor: "",
    idCurso: "",
    idGradoSeccion: ""
  };

  const [assignments, setAssignments] = useState([]);
  const [teachers, setTeachers] = useState([]);
  const [courses, setCourses] = useState([]);
  const [groups, setGroups] = useState([]);
  const [summary, setSummary] = useState({
    total: 0,
    activas: 0,
    inactivas: 0
  });
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("TODOS");
  const [form, setForm] = useState(EMPTY_FORM);
  const [editing, setEditing] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    setError("");

    try {
      const data =
        await platformService.getAdminAssignments(
          session
        );

      setAssignments(data.assignments);
      setTeachers(data.teachers);
      setCourses(data.courses);
      setGroups(data.groups);
      setSummary(data.summary);
    } catch (err) {
      setError(
        err?.message ||
          "No se pudieron cargar las asignaciones."
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  const activeTeachers = useMemo(
    () =>
      teachers.filter(
        teacher =>
          teacher.estado === "ACTIVO"
      ),
    [teachers]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();

    return assignments.filter(
      (assignment) => {
        if (
          filter !== "TODOS" &&
          assignment.estado !== filter
        ) {
          return false;
        }

        if (!q) return true;

        return [
          assignment.id,
          assignment.profesorNombre,
          assignment.profesorUsuario,
          assignment.cursoNombre,
          assignment.cursoArea,
          assignment.grupoEtiqueta
        ]
          .join(" ")
          .toLowerCase()
          .includes(q);
      }
    );
  }, [assignments, search, filter]);

  function startCreate() {
    setForm(EMPTY_FORM);
    setEditing(false);
    setShowForm(true);
    setMessage("");
    setError("");
  }

  function startEdit(assignment) {
    setForm({
      id: assignment.id,
      idProfesor:
        assignment.idProfesor,
      idCurso:
        assignment.idCurso,
      idGradoSeccion:
        assignment.idGradoSeccion
    });

    setEditing(true);
    setShowForm(true);
    setMessage("");
    setError("");

    window.scrollTo({
      top: 0,
      behavior: "smooth"
    });
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    setError("");

    try {
      const result = editing
        ? await platformService.updateAssignment(
            session,
            form
          )
        : await platformService.createAssignment(
            session,
            form
          );

      setMessage(
        result.mensaje ||
          (editing
            ? "Asignación actualizada."
            : "Asignación creada.")
      );

      setShowForm(false);
      setEditing(false);
      setForm(EMPTY_FORM);

      await load();
    } catch (err) {
      setError(
        err?.message ||
          "No se pudo guardar la asignación."
      );
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(assignment) {
    const next =
      assignment.estado === "ACTIVO"
        ? "INACTIVO"
        : "ACTIVO";

    const action =
      next === "ACTIVO"
        ? "reactivar"
        : "desactivar";

    if (
      !window.confirm(
        `¿Seguro que deseas ${action} esta asignación?\n\n${assignment.profesorNombre} · ${assignment.cursoNombre} · ${assignment.grupoEtiqueta}`
      )
    ) {
      return;
    }

    setBusy(true);
    setMessage("");
    setError("");

    try {
      const result =
        await platformService.setAssignmentStatus(
          session,
          assignment.id,
          next
        );

      setMessage(
        result.mensaje ||
          "Estado actualizado."
      );

      await load();
    } catch (err) {
      setError(
        err?.message ||
          "No se pudo cambiar el estado."
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="portalStudentShell">
      <header className="portalStudentTopbar">
        <div className="portalBrand compact">
          <img
            src="/logo-copacabana.png"
            alt="Colegio Nuestra Señora de Copacabana"
          />
          <div>
            <strong>
              Colegio Nuestra Señora de Copacabana
            </strong>
            <span>
              Administración · Asignaciones
            </span>
          </div>
        </div>

        <button onClick={onLogout}>
          Cerrar sesión
        </button>
      </header>

      <main className="portalStudentsMain">
        <div className="portalStudentsTopline">
          <button
            className="portalCourseBack"
            onClick={onBack}
          >
            ← Administración
          </button>

          <button
            className="portalPrimarySmall"
            onClick={startCreate}
          >
            + Nueva asignación
          </button>
        </div>

        <section className="portalStudentsHero">
          <div>
            <p>Gestión académica</p>
            <h1>Asignaciones</h1>
            <span>
              Relaciona profesores, cursos y
              grados/secciones.
            </span>
          </div>

          <div className="portalStudentStats">
            <div>
              <strong>{summary.total}</strong>
              <span>Total</span>
            </div>
            <div>
              <strong>{summary.activas}</strong>
              <span>Activas</span>
            </div>
            <div>
              <strong>{summary.inactivas}</strong>
              <span>Inactivas</span>
            </div>
          </div>
        </section>

        {message && (
          <div className="portalSuccessNotice">
            {message}
          </div>
        )}

        {error && (
          <div className="portalLoginError portalWideError">
            {error}
          </div>
        )}

        {showForm && (
          <section className="portalStudentFormCard">
            <div className="portalStudentFormHeading">
              <div>
                <p>
                  {editing
                    ? "Editar relación"
                    : "Nueva relación"}
                </p>
                <h2>
                  {editing
                    ? "Editar asignación"
                    : "Crear asignación"}
                </h2>
                <span>
                  Elige qué profesor dicta qué
                  curso y en qué salón.
                </span>
              </div>

              <button
                type="button"
                onClick={() =>
                  setShowForm(false)
                }
              >
                Cerrar
              </button>
            </div>

            <form
              className="portalStudentForm portalAssignmentForm"
              onSubmit={submit}
            >
              <label>
                <span>Profesor</span>
                <select
                  value={form.idProfesor}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      idProfesor:
                        event.target.value
                    })
                  }
                >
                  <option value="">
                    Selecciona un profesor
                  </option>

                  {activeTeachers.map(
                    teacher => (
                      <option
                        key={teacher.id}
                        value={teacher.id}
                      >
                        {teacher.nombres}{" "}
                        {teacher.apellidos} ·{" "}
                        {teacher.usuario}
                      </option>
                    )
                  )}
                </select>
              </label>

              <label>
                <span>Curso</span>
                <select
                  value={form.idCurso}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      idCurso:
                        event.target.value
                    })
                  }
                >
                  <option value="">
                    Selecciona un curso
                  </option>

                  {courses.map(course => (
                    <option
                      key={course.id}
                      value={course.id}
                    >
                      {course.nombre} ·{" "}
                      {course.area}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span>Grado / sección</span>
                <select
                  value={
                    form.idGradoSeccion
                  }
                  onChange={(event) =>
                    setForm({
                      ...form,
                      idGradoSeccion:
                        event.target.value
                    })
                  }
                >
                  <option value="">
                    Selecciona un grupo
                  </option>

                  {groups.map(group => (
                    <option
                      key={group.id}
                      value={group.id}
                    >
                      {group.etiqueta}
                    </option>
                  ))}
                </select>
              </label>

              <div className="portalStudentFormActions">
                <button
                  type="button"
                  onClick={() =>
                    setShowForm(false)
                  }
                >
                  Cancelar
                </button>

                <button
                  className="portalLoginSubmit"
                  disabled={busy}
                >
                  {busy
                    ? "Guardando…"
                    : editing
                      ? "Guardar cambios"
                      : "Crear asignación"}
                </button>
              </div>
            </form>
          </section>
        )}

        <section className="portalStudentsTools">
          <input
            value={search}
            onChange={(event) =>
              setSearch(event.target.value)
            }
            placeholder="Buscar profesor, curso, salón o ID"
          />

          <div className="portalFilterTabs">
            {[
              "TODOS",
              "ACTIVO",
              "INACTIVO"
            ].map(value => (
              <button
                key={value}
                className={
                  filter === value
                    ? "active"
                    : ""
                }
                onClick={() =>
                  setFilter(value)
                }
              >
                {value === "TODOS"
                  ? "Todas"
                  : value === "ACTIVO"
                    ? "Activas"
                    : "Inactivas"}
              </button>
            ))}
          </div>
        </section>

        <section className="portalAssignmentsList">
          {loading ? (
            <div className="portalCoursesLoading">
              Cargando asignaciones…
            </div>
          ) : filtered.length === 0 ? (
            <div className="portalStudentsEmpty">
              <strong>
                No hay asignaciones para mostrar
              </strong>
              <span>
                Usa “Nueva asignación” para
                relacionar el primer profesor.
              </span>
            </div>
          ) : (
            filtered.map(assignment => (
              <article
                className="portalAssignmentRow"
                key={assignment.id}
              >
                <div className="portalAssignmentTeacher">
                  <span>Profesor</span>
                  <strong>
                    {assignment.profesorNombre}
                  </strong>
                  <small>
                    {assignment.profesorUsuario} ·{" "}
                    {assignment.id}
                  </small>
                </div>

                <div className="portalAssignmentCourse">
                  <span>Curso</span>
                  <strong>
                    {assignment.cursoNombre}
                  </strong>
                  <small>
                    {assignment.cursoArea}
                  </small>
                </div>

                <div className="portalAssignmentGroup">
                  <span>Salón</span>
                  <strong>
                    {assignment.grupoEtiqueta}
                  </strong>
                </div>

                <div
                  className={`portalStudentState ${
                    assignment.estado === "ACTIVO"
                      ? "active"
                      : "inactive"
                  }`}
                >
                  {assignment.estado === "ACTIVO"
                    ? "Activo"
                    : "Inactivo"}
                </div>

                <div className="portalStudentActions">
                  <button
                    onClick={() =>
                      startEdit(assignment)
                    }
                  >
                    Editar
                  </button>

                  <button
                    className="dangerGhost"
                    onClick={() =>
                      changeStatus(assignment)
                    }
                  >
                    {assignment.estado === "ACTIVO"
                      ? "Desactivar"
                      : "Activar"}
                  </button>
                </div>
              </article>
            ))
          )}
        </section>
      </main>
    </div>
  );
}

function AdminDashboard({ session, onLogout }) {
  const [view, setView] = useState("dashboard");
  const [studentCount, setStudentCount] = useState("—");
  const [teacherCount, setTeacherCount] = useState("—");
  const [assignmentCount, setAssignmentCount] = useState("—");

  useEffect(() => {
    let cancelled = false;

    Promise.allSettled([
      platformService.getAdminStudents(session),
      platformService.getAdminTeachers(session),
      platformService.getAdminAssignments(session)
    ]).then(([
      studentsResult,
      teachersResult,
      assignmentsResult
    ]) => {
      if (cancelled) return;

      if (
        studentsResult.status === "fulfilled"
      ) {
        setStudentCount(
          studentsResult.value.summary.total
        );
      }

      if (
        teachersResult.status === "fulfilled"
      ) {
        setTeacherCount(
          teachersResult.value.summary.total
        );
      }

      if (
        assignmentsResult.status === "fulfilled"
      ) {
        setAssignmentCount(
          assignmentsResult.value.summary.total
        );
      }
    });

    return () => {
      cancelled = true;
    };
  }, [session]);

  if (view === "students") {
    return (
      <StudentsAdmin
        session={session}
        onBack={() => setView("dashboard")}
        onLogout={onLogout}
      />
    );
  }

  if (view === "teachers") {
    return (
      <TeachersAdmin
        session={session}
        onBack={() => setView("dashboard")}
        onLogout={onLogout}
      />
    );
  }

  if (view === "assignments") {
    return (
      <AssignmentsAdmin
        session={session}
        onBack={() => setView("dashboard")}
        onLogout={onLogout}
      />
    );
  }

  const modules = [
    {
      key: "students",
      title: "Alumnos",
      description: "Crear, editar, activar o desactivar cuentas de alumnos.",
      count: studentCount
    },
    {
      key: "teachers",
      title: "Profesores",
      description: "Gestionar docentes y sus accesos a la plataforma.",
      count: teacherCount
    },
    {
      key: "courses",
      title: "Cursos",
      description: "Administrar el catálogo académico del colegio.",
      count: "15"
    },
    {
      key: "groups",
      title: "Grados y secciones",
      description: "Gestionar Colegio y Academia con sus respectivos grupos.",
      count: "18"
    },
    {
      key: "assignments",
      title: "Asignaciones",
      description: "Relacionar profesores, cursos y salones.",
      count: assignmentCount
    }
  ];

  return (
    <div className="portalStudentShell">
      <header className="portalStudentTopbar">
        <div className="portalBrand compact">
          <img src="/logo-copacabana.png" alt="Colegio Nuestra Señora de Copacabana" />
          <div>
            <strong>Colegio Nuestra Señora de Copacabana</strong>
            <span>Panel de administración</span>
          </div>
        </div>
        <button onClick={onLogout}>Cerrar sesión</button>
      </header>

      <main className="portalAdminMain">
        <section className="portalAdminWelcome">
          <div>
            <p>Administración</p>
            <h1>Bienvenido, {session.user.name}</h1>
            <span>Usuario {session.user.username} · ID {session.user.id}</span>
          </div>
          <div className="portalAdminStatus">
            <span>API</span>
            <strong>Conectada</strong>
          </div>
        </section>

        <section className="portalAdminGrid">
          {modules.map((module) => (
            <button
              key={module.key}
              className={`portalAdminCard ${
                ["students", "teachers", "assignments"].includes(module.key)
                  ? "enabled"
                  : ""
              }`}
              type="button"
              onClick={() => {
                if (module.key === "students") {
                  setView("students");
                }

                if (module.key === "teachers") {
                  setView("teachers");
                }

                if (module.key === "assignments") {
                  setView("assignments");
                }
              }}
            >
              <div>
                <p>Gestión</p>
                <h2>{module.title}</h2>
                <span>{module.description}</span>
              </div>
              <b>{module.count}</b>
            </button>
          ))}
        </section>

        <div className="portalAdminNext">
          <strong>V27 · Asignaciones académicas</strong>
          <span>Ya puedes relacionar Profesor → Curso → Grado/Sección. El siguiente paso será mostrar estas asignaciones dentro de “Mis cursos” del profesor.</span>
        </div>
      </main>
    </div>
  );
}

function StudentDashboard({
  session,
  onLogout
}) {
  const [courses, setCourses] = useState([]);
  const [group, setGroup] = useState(null);
  const [activeCourseId, setActiveCourseId] =
    useState("");
  const [content, setContent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [courseLoading, setCourseLoading] =
    useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError("");

      try {
        const data =
          await platformService.getStudentCourses(
            session
          );

        if (!cancelled) {
          setCourses(data.courses);
          setGroup(data.group);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err?.message ||
              "No se pudieron cargar tus cursos."
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    load();

    return () => {
      cancelled = true;
    };
  }, []);

  const activeCourse = useMemo(
    () =>
      courses.find(
        course =>
          course.id === activeCourseId
      ) || null,
    [courses, activeCourseId]
  );

  async function openCourse(course) {
    setActiveCourseId(course.id);
    setContent(null);
    setCourseLoading(true);
    setError("");

    try {
      const next =
        await platformService.getCourseContent(
          session,
          course.id
        );

      setContent(next);
    } catch (err) {
      setError(
        err?.message ||
          "No se pudo cargar el curso."
      );
    } finally {
      setCourseLoading(false);
    }

    window.scrollTo({
      top: 0,
      behavior: "smooth"
    });
  }

  function openExam(exam) {
    const params =
      new URLSearchParams();

    params.set("modo", "alumno");
    params.set(
      "examenId",
      exam.id
    );

    params.set(
      "v",
      exam.fechaActualizacion ||
        exam.fechaPublicacion ||
        "1"
    );

    window.location.href =
      `${window.location.pathname}?${params.toString()}`;
  }

  if (activeCourse) {
    const exams =
      content?.exams || [];

    return (
      <div className="portalStudentShell">
        <header className="portalStudentTopbar">
          <div className="portalBrand compact">
            <img
              src="/logo-copacabana.png"
              alt="Colegio Nuestra Señora de Copacabana"
            />
            <div>
              <strong>
                Colegio Nuestra Señora de Copacabana
              </strong>
              <span>Portal del alumno</span>
            </div>
          </div>

          <button onClick={onLogout}>
            Cerrar sesión
          </button>
        </header>

        <main className="portalCourseView">
          <button
            className="portalCourseBack"
            onClick={() => {
              setActiveCourseId("");
              setContent(null);
              setError("");
            }}
          >
            ← Mis cursos
          </button>

          <div className="portalCourseHero">
            <CourseGlyph
              short={activeCourse.short}
            />
            <div>
              <p>{activeCourse.area}</p>
              <h1>{activeCourse.name}</h1>
              <span>
                {group?.etiqueta ||
                  session.user.gradeSection}
              </span>
            </div>
          </div>

          {error && (
            <div className="portalStudentError">
              {error}
            </div>
          )}

          <div className="portalCourseColumns">
            <section className="portalCourseModule">
              <div>
                <p>Curso</p>
                <h2>Materiales</h2>
              </div>

              <div className="portalCourseEmpty">
                <span>—</span>
                <strong>
                  Sin publicaciones
                </strong>
                <p>
                  Los materiales se habilitarán
                  en una siguiente etapa.
                </p>
              </div>
            </section>

            <section className="portalCourseModule">
              <div>
                <p>Curso</p>
                <h2>Tareas</h2>
              </div>

              <div className="portalCourseEmpty">
                <span>—</span>
                <strong>
                  Sin publicaciones
                </strong>
                <p>
                  Las tareas se habilitarán
                  en una siguiente etapa.
                </p>
              </div>
            </section>

            <section className="portalCourseModule portalExamModule">
              <div>
                <p>Evaluaciones</p>
                <h2>Exámenes</h2>
              </div>

              {courseLoading ? (
                <div className="portalCourseEmpty">
                  <span>…</span>
                  <strong>
                    Cargando exámenes
                  </strong>
                </div>
              ) : exams.length === 0 ? (
                <div className="portalCourseEmpty">
                  <span>—</span>
                  <strong>
                    Sin exámenes publicados
                  </strong>
                  <p>
                    Cuando el profesor publique
                    una evaluación aparecerá aquí.
                  </p>
                </div>
              ) : (
                <div className="portalStudentExamList">
                  {exams.map(exam => (
                    <article
                      className="portalStudentExamCard"
                      key={exam.id}
                    >
                      <div>
                        <p>
                          {exam.entregado
                            ? "Entregado"
                            : "Disponible"}
                        </p>
                        <h3>
                          {exam.titulo}
                        </h3>
                        <span>
                          Código {exam.id}
                          {exam.entregado &&
                            exam.mostrarResultado &&
                            Number.isFinite(
                              Number(exam.nota20)
                            )
                            ? ` · Nota ${Number(
                                exam.nota20
                              ).toFixed(2)}/20`
                            : ""}
                        </span>
                      </div>

                      {exam.entregado ? (
                        <button
                          type="button"
                          className="submitted"
                          disabled
                        >
                          Entregado ✓
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            openExam(exam)
                          }
                        >
                          Rendir examen →
                        </button>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="portalStudentShell">
      <header className="portalStudentTopbar">
        <div className="portalBrand compact">
          <img
            src="/logo-copacabana.png"
            alt="Colegio Nuestra Señora de Copacabana"
          />
          <div>
            <strong>
              Colegio Nuestra Señora de Copacabana
            </strong>
            <span>Portal del alumno</span>
          </div>
        </div>

        <button onClick={onLogout}>
          Cerrar sesión
        </button>
      </header>

      <main className="portalStudentMain">
        <section className="portalStudentWelcome">
          <div>
            <p>Inicio</p>
            <h1>Mis cursos</h1>
            <span>
              {session.user.name} · DNI{" "}
              {session.user.dni} ·{" "}
              {group?.etiqueta ||
                session.user.gradeSection}
            </span>
          </div>

          <div className="portalStudentWelcomeMark">
            <span>{courses.length}</span>
            <small>cursos</small>
          </div>
        </section>

        {error && (
          <div className="portalStudentError">
            {error}
          </div>
        )}

        {loading ? (
          <div className="portalCoursesLoading">
            Cargando cursos…
          </div>
        ) : (
          COURSE_AREAS.map(area => {
            const areaCourses =
              courses.filter(
                course =>
                  course.area === area
              );

            if (!areaCourses.length) {
              return null;
            }

            return (
              <section
                className="portalCourseArea"
                key={area}
              >
                <div className="portalCourseAreaHeading">
                  <p>Área académica</p>
                  <h2>{area}</h2>
                </div>

                <div className="portalCourseGrid">
                  {areaCourses.map(course => (
                    <button
                      className="portalCourseCard"
                      key={course.id}
                      onClick={() =>
                        openCourse(course)
                      }
                    >
                      <CourseGlyph
                        short={course.short}
                      />

                      <div className="portalCourseCardText">
                        <h3>{course.name}</h3>
                        <div>
                          <span>
                            {course.materials} materiales
                          </span>
                          <span>
                            {course.tasks} tareas
                          </span>
                          <span
                            className={
                              course.exams > 0
                                ? "hasExam"
                                : ""
                            }
                          >
                            {course.exams}{" "}
                            {course.exams === 1
                              ? "examen"
                              : "exámenes"}
                          </span>
                        </div>
                      </div>

                      <b>→</b>
                    </button>
                  ))}
                </div>
              </section>
            );
          })
        )}
      </main>
    </div>
  );
}

export default function PortalApp() {
  const [role, setRole] = useState("");
  const [session, setSession] = useState(() => {
    try {
      const raw = sessionStorage.getItem(PORTAL_SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  function logout() {
    sessionStorage.removeItem(PORTAL_SESSION_KEY);
    setSession(null);
    setRole("");
  }

  if (session?.user?.mustChangePassword) {
    return (
      <PasswordChangeGate
        session={session}
        onUpdated={setSession}
        onLogout={logout}
      />
    );
  }

  if (session?.role === "student") {
    return <StudentDashboard session={session} onLogout={logout} />;
  }

  if (session?.role === "teacher") {
    window.location.replace(window.location.pathname);
    return null;
  }

  if (session?.role === "admin") {
    return <AdminDashboard session={session} onLogout={logout} />;
  }

  return (
    <div className="portalPage">
      <header className="portalHeader">
        <div className="portalBrand">
          <img src="/logo-copacabana.png" alt="Colegio Nuestra Señora de Copacabana" />
          <div>
            <strong>Colegio Nuestra Señora de Copacabana</strong>
            <span>Colegio · Academia</span>
          </div>
        </div>
        
      </header>

      <main className="portalMain">
        <section className="portalIntro">
          <p>Plataforma académica</p>
          <h1>Un solo acceso para aprender, evaluar y avanzar.</h1>
          <span>
            Cursos, tareas, materiales y exámenes en una interfaz simple y ordenada.
          </span>
        </section>

        <section className="portalAccessPanel">
          {!role ? (
            <>
              <div className="portalAccessHeading">
                <p>Bienvenido</p>
                <h2>¿Cómo deseas ingresar?</h2>
                <span>Selecciona tu tipo de acceso.</span>
              </div>
              <RoleChooser onSelect={setRole} />
            </>
          ) : (
            <LoginForm
              role={role}
              onBack={() => setRole("")}
              onSuccess={setSession}
            />
          )}
        </section>
      </main>

      <footer className="portalFooter">
        <span>Disciplina, estudio y superación</span>
        <span>COPACABANA - API · V27</span>
      </footer>
    </div>
  );
}
