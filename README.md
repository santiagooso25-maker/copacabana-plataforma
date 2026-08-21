# Colegio Nuestra Señora de Copacabana — Recortador V4

## Nuevo en V4
- Guardar una página completa como lectura/contexto.
- Guardar solo una selección como contexto.
- Añadir otra página completa al mismo contexto.
- Añadir una selección de otra página al mismo contexto.
- Vincular una pregunta a un contexto.
- Cambiar el contexto de una pregunta ya guardada.
- Renombrar y eliminar contextos.
- Si se elimina un contexto, las preguntas permanecen guardadas pero quedan sin contexto.
- Todo continúa en IndexedDB, sin servicios externos.

## Caso de uso
Ejemplo:
1. Página 1 contiene “Texto N.º 1” + infografía.
2. Guardar página completa como “Texto N.º 1”.
3. Ir a página 2.
4. Recortar Pregunta 1.
5. Elegir “Texto N.º 1” en “Lectura / contexto asociado”.
6. Aprobar y guardar.
7. Repetir para las demás preguntas del mismo texto.

## Instalar actualización
Reemplaza estos archivos en tu proyecto:
- src/main.jsx
- src/db.js
- src/styles.css

No necesitas volver a ejecutar npm install.
