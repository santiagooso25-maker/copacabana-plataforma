// Capa reemplazable de almacenamiento de archivos.
// Hoy está en modo local de desarrollo. Más adelante se conectará a Google Drive.
// Si el proyecto migra a Vercel Blob, las pantallas seguirán llamando los mismos métodos.

export const fileStorageService = {
  provider: "local-preview",

  async uploadTaskFile() {
    throw new Error("El almacenamiento de tareas todavía no está conectado.");
  },

  async deleteTaskFile() {
    throw new Error("El almacenamiento de tareas todavía no está conectado.");
  },

  async getTaskFileUrl() {
    throw new Error("El almacenamiento de tareas todavía no está conectado.");
  }
};
